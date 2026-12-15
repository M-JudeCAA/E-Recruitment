const prisma = require('../config/db');
const { AppError } = require('../utils/errorResponse');
const reservePool = require('./reservePoolService');

// ===========================================================================
// The post-interview merit list - step three of the selection workflow:
//
//   1. Interview shortlist (applicationController.shortlist / vacancyController
//      .saveRanking, approved by applicationController.approveShortlist) -
//      WHO gets interviewed. No Primary/Reserve any more: before an interview
//      nobody knows who the best candidate is.
//   2. Interviews (interviewController) - each candidate's round is scored by
//      the panel and finalized with a Shortlist / Hold / Reject verdict.
//   3. Merit list (this file) - the interviewed candidates ranked on their
//      results. The top positionsRequired "Shortlist" candidates are Primary
//      (offers are recommended for them); everyone else on the list is
//      Reserve, promoted in merit order when a Primary declines their offer
//      (workflowService.handleOfferDeclined). Proposed by a
//      Senior_HR_Officer+, approved by a Principal_HR_Officer+ who didn't
//      propose it - for interviews scored on paper. Where the interview
//      panel scored them (15 Dec 2026), the interview report carries the
//      proposed merit list and EXCO's decision on it IS the approved list
//      (setFromExco); propose and approve are refused there.
//
// A "Hold" verdict means "appointable, but not first choice": such a
// candidate may sit on the list, but only in Reserve and only below every
// candidate the panel recommended outright.
// ===========================================================================

const ELIGIBLE_VERDICTS = ['Shortlist', 'Hold'];
// Offer statuses that mean the merit list has already been acted on. Once
// any application on the vacancy holds one, the list is locked: reserves
// are then managed only by the decline cascade, never by re-ranking under a
// candidate who already has an offer in hand.
const ACTIVE_OFFER_STATUSES = ['Recommended', 'Returned', 'Approved', 'Extended', 'Accepted'];
// Still somewhere in the interview pipeline - shown on the board as "not
// ready yet" so HR can see who the list is waiting on.
const IN_INTERVIEW_STATUSES = ['Shortlisted', 'InterviewScheduled'];

// Every merit-list column reset - an application leaving the list (dropped
// on re-proposal, or rejected outright).
const CLEARED_MERIT = {
  meritRank: null, meritListStatus: null, meritStatus: null,
  meritProposedAt: null, meritProposedById: null, meritApprovedAt: null, meritApprovedById: null
};

const CANDIDATE_SELECT = { id: true, fullName: true, candidateType: true };
const ROUNDS_INCLUDE = { orderBy: { roundNumber: 'asc' } };

// The round that speaks for a candidate: the most recent one that actually
// took place. Cancelled and no-show rounds never happened, so they neither
// count nor cancel an earlier verdict - same rule recommendOffer applies.
function latestHeldRound(rounds = []) {
  return rounds
    .filter((r) => !['Cancelled', 'NoShow'].includes(r.status))
    .sort((a, b) => b.roundNumber - a.roundNumber)[0] || null;
}

// { round, score, recommendation } when the latest held round has a
// finalized, merit-list-worthy verdict; otherwise null.
function interviewOutcome(application) {
  const round = latestHeldRound(application.interviewRounds);
  if (!round || round.score == null || !ELIGIBLE_VERDICTS.includes(round.recommendation)) return null;
  return { round, score: round.score, recommendation: round.recommendation };
}

// Why an application can't go on the merit list, or null if it can.
function ineligibilityReason(application) {
  if (application.status !== 'Interviewed') {
    return `is at status "${application.status}" - only interviewed candidates can be ranked`;
  }
  if (!interviewOutcome(application)) {
    return 'has no finalized "Shortlist" or "Hold" interview verdict';
  }
  return null;
}

// "Shortlist" verdicts first, then by interview score - the default order a
// fresh merit list starts from, and what "Reset to interview scores" restores.
function compareByResult(a, b) {
  const va = a.recommendation === 'Shortlist' ? 0 : 1;
  const vb = b.recommendation === 'Shortlist' ? 0 : 1;
  return va - vb || (b.interviewScore ?? -1) - (a.interviewScore ?? -1);
}

/**
 * Primary/Reserve for an ordered list of verdicts: the first
 * positionsRequired candidates are Primary, provided the panel recommended
 * them outright. Throws when a "Hold" candidate is ranked above a
 * "Shortlist" one. Shared by propose() and (mirrored) the frontend board.
 */
function assignListStatus(orderedVerdicts, positionsRequired) {
  let seenHold = false;
  return orderedVerdicts.map((verdict, i) => {
    if (verdict === 'Hold') seenHold = true;
    else if (seenHold) {
      throw new AppError('A candidate the panel put on "Hold" cannot be ranked above one it recommended ("Shortlist")', 422);
    }
    return i < positionsRequired && verdict === 'Shortlist' ? 'Primary' : 'Reserve';
  });
}

function toRow(app) {
  const outcome = interviewOutcome(app);
  const round = outcome?.round || latestHeldRound(app.interviewRounds);
  return {
    applicationId: app.id,
    candidateId: app.candidate.id,
    candidateName: app.candidate.fullName,
    candidateType: app.candidate.candidateType,
    status: app.status,
    rankVersion: app.rankVersion,
    shortlistScore: app.shortlistScore,
    interviewScore: round?.score ?? null,
    recommendation: round?.recommendation ?? null,
    roundId: round?.id ?? null,
    roundNumber: round?.roundNumber ?? null,
    roundStatus: round?.status ?? null,
    // The panel's signed score sheet, for the reviewer to check the score
    // and verdict against before approving the list.
    scoreSheetUrl: round?.scoreSheetUrl ?? null,
    scoreSheetName: round?.scoreSheetName ?? null,
    meritRank: app.meritRank,
    meritListStatus: app.meritListStatus,
    meritStatus: app.meritStatus,
    offerStatus: app.offer?.status || null,
    offerId: app.offer?.id || null,
    // The whole offer, so the merit list can show its terms and act on it.
    offer: app.offer || null
  };
}

/**
 * Everything the merit list screen needs for one vacancy: the list as it
 * stands, interviewed candidates not (yet) on it, who is still being
 * interviewed, and whether it can still be changed.
 */
async function getBoard(vacancyId) {
  const vacancy = await prisma.vacancy.findUnique({
    where: { id: vacancyId },
    select: { id: true, jobRef: true, title: true, positionsRequired: true, status: true }
  });
  if (!vacancy) throw new AppError('Vacancy not found', 404);

  const applications = await prisma.application.findMany({
    where: { vacancyId, status: { in: [...IN_INTERVIEW_STATUSES, 'Interviewed', 'Offered'] } },
    include: {
      candidate: { select: CANDIDATE_SELECT },
      interviewRounds: ROUNDS_INCLUDE,
      offer: { include: { recommendedBy: { select: { name: true } }, returnedBy: { select: { name: true } } } },
      meritProposedBy: { select: { id: true, name: true } },
      meritApprovedBy: { select: { id: true, name: true } }
    }
  });

  const onList = applications.filter((a) => a.meritStatus != null).sort((a, b) => a.meritRank - b.meritRank);
  const entries = onList.map(toRow);
  const eligible = applications
    .filter((a) => a.meritStatus == null && !ineligibilityReason(a))
    .map(toRow)
    .sort(compareByResult);
  const awaiting = applications
    .filter((a) => a.meritStatus == null && (IN_INTERVIEW_STATUSES.includes(a.status)
      || (a.status === 'Interviewed' && !interviewOutcome(a))))
    .map(toRow);

  const proposed = onList.filter((a) => a.meritStatus === 'Proposed');
  const state = proposed.length > 0 ? 'Proposed' : onList.length > 0 ? 'Approved' : 'NotStarted';
  const latest = (rows, at) => rows.reduce((best, a) => (!best || (a[at] && a[at] > best[at]) ? a : best), null);
  const lastProposal = latest(onList, 'meritProposedAt');
  const lastApproval = latest(onList.filter((a) => a.meritStatus === 'Approved'), 'meritApprovedAt');
  const locked = applications.some((a) => a.offer && ACTIVE_OFFER_STATUSES.includes(a.offer.status));
  const excoOrder = await excoOrderFor(vacancyId);
  const gate = await panelGate(vacancyId);
  // The reserve list's retention (reservePoolService): reserves can be moved
  // up only until then.
  const reservePoolMonths = await reservePool.months();
  const reserveListExpiresAt = state === 'Approved' && lastApproval?.meritApprovedAt
    ? reservePool.expiresAt(lastApproval.meritApprovedAt, reservePoolMonths) : null;

  return {
    vacancy,
    state,
    locked,
    reservePoolMonths,
    reserveListExpiresAt,
    reserveListLapsed: Boolean(reserveListExpiresAt && reserveListExpiresAt <= new Date()),
    proposedBy: lastProposal?.meritProposedBy ? { ...lastProposal.meritProposedBy, at: lastProposal.meritProposedAt } : null,
    approvedBy: state === 'Approved' && lastApproval?.meritApprovedBy
      ? { ...lastApproval.meritApprovedBy, at: lastApproval.meritApprovedAt } : null,
    entries,
    eligible,
    awaiting,
    // EXCO changed the order of appointment on the interview report: the
    // merit list follows it (propose refuses another order), with its reason.
    excoOrder,
    // The interview panel still to close ('panel') or EXCO's decision on its
    // report still to record ('exco') - proposing is refused until then.
    waitingFor: gate?.waitingFor && state === 'NotStarted' ? { step: gate.waitingFor, message: gate.message } : null,
    // Set by EXCO's decision on the interview report - nothing to propose
    // or approve here (15 Dec 2026).
    fromExco: Boolean(gate),
    suggestedOrder: [...entries.filter((e) => e.status === 'Interviewed'), ...eligible]
      .sort((a, b) => byExco(excoOrder, a) - byExco(excoOrder, b) || compareByResult(a, b)).map((r) => r.applicationId)
  };
}

// Interviews scored by the interview panel (8 Dec 2026): the merit list
// follows the panel's report, once EXCO has approved it. What it is still
// waiting for, or null.
const PANEL_GATES = {
  panel: { code: 'PANEL_NOT_CLOSED', message: 'The interview panel is still scoring - close it, then record EXCO’s decision on its report: that sets the merit list' },
  exco: { code: 'EXCO_REPORT_APPROVAL_REQUIRED', message: 'The merit list is set by EXCO’s decision on the interview report - record it with the signed minute' },
  fromExco: { code: 'MERIT_FROM_EXCO', message: 'This merit list was set by EXCO’s decision on the interview report and is not proposed or approved here' }
};
async function panelGate(vacancyId) {
  const panel = await prisma.interviewPanel.findUnique({ where: { vacancyId }, select: { status: true, excoDocumentUrl: true } });
  if (panel && panel.status !== 'Closed') return { waitingFor: 'panel', ...PANEL_GATES.panel };
  if (panel && !panel.excoDocumentUrl) return { waitingFor: 'exco', ...PANEL_GATES.exco };
  if (panel) return { waitingFor: null, ...PANEL_GATES.fromExco };
  return null;
}

/**
 * EXCO's decision on the interview report sets the approved merit list
 * (15 Dec 2026): order = application ids in EXCO's order of appointment
 * (the panel's, unless EXCO changed it). The first positionsRequired are
 * Primary, the rest Reserve - all passed the panel, so there is no Hold.
 * Written inside the caller's transaction (tx); throws CHANGED when someone
 * is no longer Interviewed.
 */
async function setFromExco(tx, order, positionsRequired, approverId, now = new Date()) {
  for (const [i, id] of order.entries()) {
    const row = await tx.application.updateMany({
      where: { id, status: 'Interviewed' },
      data: {
        meritRank: i + 1, meritListStatus: i < positionsRequired ? 'Primary' : 'Reserve', meritStatus: 'Approved',
        meritProposedAt: now, meritProposedById: null, meritApprovedAt: now, meritApprovedById: approverId,
        rankVersion: { increment: 1 }
      }
    });
    if (row.count === 0) throw Object.assign(new Error('changed'), { code: 'CHANGED' });
  }
  const primary = Math.min(order.length, positionsRequired);
  return { primaryCount: primary, reserveCount: order.length - primary };
}

// Position in EXCO's order (those it didn't place come after).
function byExco(excoOrder, row) {
  const i = excoOrder ? excoOrder.order.indexOf(row.applicationId) : -1;
  return i < 0 ? Number.MAX_SAFE_INTEGER : i;
}

// Required here: excoDecisionService reaches this file through the closure service.
const excoOrderFor = (vacancyId) => require('./excoDecisionService').excoOrder(vacancyId);

/**
 * Proposes (or re-proposes) the vacancy's merit list: applicationIds in
 * merit order, applicationRankVersions the rankVersion the client saw for
 * each. Candidates dropped from a previous list come off it. Everything is
 * written in one transaction; the list needs a fresh approval afterwards.
 */
async function propose(vacancyId, applicationIds, applicationRankVersions, proposedById) {
  const vacancy = await prisma.vacancy.findUnique({ where: { id: vacancyId } });
  if (!vacancy) throw new AppError('Vacancy not found', 404);
  const waiting = await panelGate(vacancyId);
  if (waiting) throw new AppError(waiting.message, 409, waiting.code);

  const all = await prisma.application.findMany({
    where: { vacancyId },
    include: { candidate: { select: CANDIDATE_SELECT }, interviewRounds: { orderBy: { roundNumber: 'asc' } }, offer: true }
  });
  if (all.some((a) => a.offer && ACTIVE_OFFER_STATUSES.includes(a.offer.status))) {
    throw new AppError('Offers have already been made from this merit list, so it can no longer be re-ranked. A declined offer moves the next reserve up automatically.', 409);
  }

  const byId = new Map(all.map((a) => [a.id, a]));
  const listed = applicationIds.map((id) => byId.get(id));
  // EXCO's order of appointment, where it changed the panel's: the candidates
  // it placed keep its order relative to each other.
  const excoOrder = await excoOrderFor(vacancyId);
  if (excoOrder) {
    const placed = applicationIds.filter((id) => excoOrder.order.includes(id));
    const expected = excoOrder.order.filter((id) => placed.includes(id));
    if (placed.some((id, i) => id !== expected[i])) {
      throw new AppError('EXCO set the order of appointment on the interview report - keep its order on the merit list', 409, 'EXCO_ORDER');
    }
  }
  if (listed.some((a) => !a)) throw new AppError('One or more application ids do not belong to this vacancy', 400);
  // Same optimistic-concurrency rule as the interview shortlist
  // (vacancyController.saveRanking): anything written since this client
  // loaded the board rejects the whole list rather than overwriting it.
  // Everyone on the current list who isn't on the new one comes off it -
  // including a candidate whose offer was declined or withdrawn (an offer
  // still in play would have locked the list above).
  const previous = all.filter((a) => a.meritStatus != null && !applicationIds.includes(a.id));
  for (const a of [...listed, ...previous]) {
    if (applicationRankVersions[a.id] !== undefined && applicationRankVersions[a.id] !== a.rankVersion) {
      throw new AppError('The merit list has changed since you loaded it - please refresh and try again', 409);
    }
  }
  if (listed.some((a) => applicationRankVersions[a.id] === undefined)) {
    throw new AppError('applicationRankVersions must include an integer rankVersion for every application id', 400);
  }
  for (const a of listed) {
    const reason = ineligibilityReason(a);
    if (reason) throw new AppError(`${a.candidate.fullName} ${reason}`, 422);
  }

  const statuses = assignListStatus(listed.map((a) => interviewOutcome(a).recommendation), vacancy.positionsRequired);
  const now = new Date();
  await prisma.$transaction([
    ...listed.map((a, i) => prisma.application.update({
      where: { id: a.id },
      data: {
        meritRank: i + 1, meritListStatus: statuses[i], meritStatus: 'Proposed',
        meritProposedAt: now, meritProposedById: proposedById,
        meritApprovedAt: null, meritApprovedById: null,
        rankVersion: { increment: 1 }
      }
    })),
    ...previous.map((a) => prisma.application.update({
      where: { id: a.id },
      data: { ...CLEARED_MERIT, rankVersion: { increment: 1 } }
    }))
  ]);

  return {
    vacancy,
    primaryCount: statuses.filter((s) => s === 'Primary').length,
    reserveCount: statuses.filter((s) => s === 'Reserve').length
  };
}

/**
 * Approves the proposed merit list as one decision. Blocked for anyone who
 * proposed any of it - the same self-approval rule as the shortlist
 * (workflowService.assertNotSelfApprovedShortlist).
 *
 * seenVersions ({ applicationId: rankVersion }, from the board the approver
 * reviewed), when sent, pins the approval to that list: every proposal
 * bumps rankVersion, so a list re-proposed or changed since is refused
 * (409 MERIT_LIST_CHANGED) rather than approved unseen. Each row is
 * approved only at the version seen, all in one transaction.
 */
const MERIT_LIST_CHANGED = 'The merit list has changed since you opened it - refresh, review it again and then approve';
function meritListChanged() {
  const err = new AppError(MERIT_LIST_CHANGED, 409);
  err.code = 'MERIT_LIST_CHANGED';
  return err;
}

// actingForId: the delegator, when the approver got here under a delegation -
// their authority can't approve a list they proposed.
async function approve(vacancyId, approverId, seenVersions, actingForId = null) {
  const gate = await panelGate(vacancyId);
  if (gate) throw new AppError(gate.message, 409, gate.code);
  const proposed = await prisma.application.findMany({
    where: { vacancyId, meritStatus: 'Proposed' },
    select: { id: true, meritProposedById: true, meritListStatus: true, rankVersion: true }
  });
  if (proposed.length === 0) throw new AppError('No proposed merit list is awaiting approval for this vacancy', 422);
  if (proposed.some((a) => a.meritProposedById === approverId)) {
    throw new AppError('You proposed this merit list, so it must be approved by another Principal HR Officer or above', 422);
  }
  if (actingForId != null && proposed.some((a) => a.meritProposedById === actingForId)) {
    throw new AppError('You are acting under a delegation from the person who proposed this merit list, so someone else must approve it', 422);
  }
  const data = { meritStatus: 'Approved', meritApprovedAt: new Date(), meritApprovedById: approverId };

  if (seenVersions == null) {
    const result = await prisma.application.updateMany({ where: { vacancyId, meritStatus: 'Proposed' }, data });
    return { approvedCount: result.count, primaryCount: proposed.filter((a) => a.meritListStatus === 'Primary').length };
  }

  if (typeof seenVersions !== 'object' || Array.isArray(seenVersions)) {
    throw new AppError('applicationRankVersions must map application ids to their rankVersion', 400);
  }
  const seenIds = Object.keys(seenVersions).map(Number);
  const sameList = seenIds.length === proposed.length
    && proposed.every((a) => Number.isInteger(seenVersions[a.id]) && seenVersions[a.id] === a.rankVersion);
  if (!sameList) throw meritListChanged();
  await prisma.$transaction(async (tx) => {
    for (const a of proposed) {
      const row = await tx.application.updateMany({
        where: { id: a.id, vacancyId, meritStatus: 'Proposed', rankVersion: seenVersions[a.id] }, data
      });
      if (row.count === 0) throw meritListChanged();
    }
  }, { timeout: 15000, maxWait: 5000 });
  return { approvedCount: proposed.length, primaryCount: proposed.filter((a) => a.meritListStatus === 'Primary').length };
}

// Approvals Center: one row per vacancy with a merit list awaiting approval.
async function listPendingApproval() {
  const rows = await prisma.application.findMany({
    where: { meritStatus: 'Proposed' },
    select: {
      vacancyId: true, meritListStatus: true, meritProposedAt: true,
      meritProposedBy: { select: { id: true, name: true } },
      vacancy: { select: { id: true, jobRef: true, title: true, positionsRequired: true } }
    }
  });
  const byVacancy = new Map();
  for (const r of rows) {
    const entry = byVacancy.get(r.vacancyId) || {
      vacancy: r.vacancy, candidates: 0, primary: 0, proposedAt: null, proposedBy: null
    };
    entry.candidates += 1;
    if (r.meritListStatus === 'Primary') entry.primary += 1;
    if (!entry.proposedAt || r.meritProposedAt > entry.proposedAt) {
      entry.proposedAt = r.meritProposedAt;
      entry.proposedBy = r.meritProposedBy;
    }
    byVacancy.set(r.vacancyId, entry);
  }
  return [...byVacancy.values()].sort((a, b) => a.proposedAt - b.proposedAt);
}

module.exports = {
  ELIGIBLE_VERDICTS, ACTIVE_OFFER_STATUSES, CLEARED_MERIT,
  latestHeldRound, interviewOutcome, ineligibilityReason, assignListStatus,
  getBoard, propose, approve, listPendingApproval, setFromExco
};
