const crypto = require('crypto');
const fs = require('fs');
const prisma = require('../config/db');
const signing = require('../services/reportSigningService');
const documents = require('../services/documentService');
const model = require('../models/interviewPanelModel');
const vacancyModel = require('../models/vacancyModel');
const rules = require('../services/interviewPanelService');
const auditService = require('../services/auditService');
const seatHandovers = require('../services/seatHandoverService');
const verification = require('../services/committeeVerificationService');
const approvalNotices = require('../services/approvalNotificationService');
const conflictOfInterest = require('../services/conflictOfInterestService');
const delegationModel = require('../models/delegationModel');
const { notify } = require('../services/notificationService');
const { notifyCandidate } = require('../services/candidateNotificationService');
const { CLEARED_MERIT, setFromExco } = require('../services/meritListService');
const hiringManagers = require('../services/hiringManagerService');
const { sendMail } = require('../utils/mailer');
const { frontendUrl, internalFrontendUrl } = require('../config/frontendUrl');
const { externalSiteOpen } = require('../config/externalSite');
const { validateEmail } = require('../utils/validators');
const { internalDomains } = require('../services/entraAuthService');
const { escapeHtml, formatWhen } = require('../utils/interviewFormat');
const { sendError } = require('../utils/errorResponse');
const { broadcastDashboardEvent } = require('../realtime/dashboardSocket');
const { ROLE_RANK } = require('../middleware/auth');
const { fileUrl } = require('../middleware/upload');
const { removeUploads } = require('../utils/uploadFiles');
const { seatHolders, seatWork } = require('../utils/seats');
const excoDecisions = require('../services/excoDecisionService');

// HR's side of a vacancy's interview panel (UAT, 8 Dec 2026 - scoring in
// the system instead of on paper; the rules are in interviewPanelService).
// HR builds the score sheet and names the panel; the DHRA approves the
// panel; HR opens scoring. Since 31 Dec 2026 panelists score on paper: the
// secretary (the chair when there is none, HR as a fallback) enters each
// panelist's marks from the signed sheets (enterPanelistMarks) and each
// panelist confirms theirs on their private link (interviewPanelistController)
// - from the moment the candidate is there, with no wait for the booked time. The secretary - or HR -
// enters each candidate's mark for each of the final interview's other
// assessments (15 Dec 2026), HR closes the panel (which writes
// the results onto the interview rounds, as recording them from a paper
// sheet used to), prints the interview report and attaches it once EXCO has
// signed it - the merit list waits for that.

const FINALIZABLE_STATUSES = ['InterviewScheduled', 'Interviewed'];
const MIN_REASON = 10;
// Shown to the candidate on My applications.
const PANEL_REASON = 'Not recommended following the interview panel\'s assessment.';

// The rounds a close writes: those still booked - and, on a panel EXCO sent
// back for review, those already recorded too.
const liveRound = (panel) => (r) => r.roundStatus === 'Scheduled' || (Boolean(panel.reopenedAt) && r.roundStatus === 'Completed');

function parseVacancyId(req, res) {
  const id = Number(req.params.vacancyId);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: 'Invalid vacancy id' }); return null; }
  return id;
}

// On Internal Careers for a panelist who signs in with Microsoft (its
// sign-in page is registered there) and for everyone while the public site
// is closed; otherwise the public site.
function linkFor(panelist) {
  const internal = !externalSiteOpen() || verification.methodFor(panelist) === 'microsoft';
  return `${internal ? internalFrontendUrl : frontendUrl}/interview-panel/${panelist.token}`;
}

const newToken = () => crypto.randomBytes(32).toString('hex');

async function audit(vacancyId, action, performedById, payload) {
  await prisma.auditLog.create({ data: { entityType: 'Vacancy', entityId: vacancyId, action, performedById, payload } });
}

// Sends a panelist their private link. Never throws. reopenReason: EXCO
// rejected the report and the panel is reopened to review its scores.
async function emailPanelist(panelist, vacancy, panel, { reopenReason, setup, signReport, signReminder } = {}) {
  const role = panelist.isChair ? 'as chair of the interview panel' : panelist.isSecretary ? 'as secretary of the interview panel' : 'as a member of the interview panel';
  const job = `<strong>${escapeHtml(vacancy.jobRef)} ${escapeHtml(vacancy.title)}</strong>`;
  // The report to sign once the panel has closed (17 Dec 2026).
  const lead = signReport || signReminder
    ? signing.signRequest('interview panel', job, { reminder: Boolean(signReminder) })
    : setup
    ? (sheetEditor(panelist, panel)
      ? `<p>The DHRA has approved the interview panel for ${job}, with you ${panelist.isSecretary ? 'as secretary' : 'as chair'}. Please use your link to check the
score sheet - the criteria, their marks and the other assessments with their shares of the final mark - make any changes, and lock it. ${panelist.isChair ? 'You can then open scoring' : 'The chair can then open scoring'}.</p>`
      : `<p>The DHRA has approved the interview panel for ${job}, with you as chair. The secretary prepares and locks the score sheet; once it is locked
you can open scoring from your link, and close the panel once every candidate has been scored.</p>`)
    : reopenReason
    ? `<p>EXCO has asked the interview panel for ${job} to review its scores:</p><blockquote>${escapeHtml(reopenReason)}</blockquote>
<p>Your link is open again. The secretary enters any changed marks from the signed sheets, giving the reason - every change is kept - and you confirm your marks again on your link. The chair, the secretary or HR closes the panel again when the review is done.</p>`
    : panelist.isSecretary
      ? `<p>You have been appointed ${role} for ${job}.
As secretary you don't score the candidates. The panelists score on paper: please enter each panelist's marks for each candidate on your private link from their signed score sheets, attaching the sheets${rules.assessmentsOf(panel).length ? `. Please also enter each candidate's mark for ${rules.assessmentsOf(panel).map((a) => escapeHtml(a.label)).join(', ').replace(/, ([^,]*)$/, ' and $1')} there, attaching the signed result sheet` : ''}. Each panelist then confirms the marks entered for them, and once every candidate has been scored you - or the chair - can close the panel.${panel.accessExpiresAt ? ` The link works until ${escapeHtml(formatWhen(panel.accessExpiresAt))}.` : ''}</p>`
      : `<p>You have been appointed ${role} for ${job}.
Please score each candidate on the paper score sheet and sign it.${sheetEditor(panelist, panel)
    ? ' As there is no secretary, you enter each panelist\'s marks on your private link from their signed sheets.'
    : ' The secretary enters your marks in the system, and you check and confirm them on your private link.'}
Other panelists' marks stay hidden until every panelist's are in for that candidate.${panelist.isChair ? ' Once every candidate has been scored, you - or the secretary - can close the panel from the same link.' : ''}${panel.accessExpiresAt ? ` The link works until ${escapeHtml(formatWhen(panel.accessExpiresAt))}.` : ''}</p>`;
  try {
    const info = await sendMail({
      from: 'public',
      to: panelist.email,
      subject: `Interview panel${reopenReason ? ' review' : signReport || signReminder ? ' report to sign' : ''} - ${vacancy.jobRef} ${vacancy.title}`,
      html: `<p>Dear ${escapeHtml(panelist.name)},</p>
${lead}
<p>Your private link (please don't share it): <a href="${linkFor(panelist)}">${linkFor(panelist)}</a></p>
<p>UCAA Human Resources</p>`
    });
    return info !== null;
  } catch (err) {
    console.error(`Could not email interview panelist ${panelist.email}:`, err.message);
    return false;
  }
}

// --- results ---

// Who scores a candidate: every panelist but the secretary (UAT, 14 Dec
// 2026) - and a secretary who scored them before that.
function scorersOf(panel, round) {
  return panel.panelists.filter((p) => !p.isSecretary || (round?.panelScores || []).some((s) => s.panelistId === p.id));
}

/** Every round the panel scores, with its result (interviewPanelService.resultFor), ranked. */
async function computeResults(panel) {
  const rounds = await model.findRounds(panel.id);
  // Marks a panelist gave before handing over their seat still count, in the seat their substitute holds.
  const everyone = [...panel.panelists, ...(panel.formerPanelists || [])];
  const byId = new Map(everyone.map((p) => [p.id, p]));
  const holders = seatHolders(panel.panelists, panel.formerPanelists || []);
  const rows = rounds.map((r) => {
    const scores = r.panelScores.filter((s) => byId.has(s.panelistId)).map((s) => ({
      scoreId: s.id,
      panelistId: s.panelistId,
      seatId: holders.get(s.panelistId),
      handedOver: Boolean(byId.get(s.panelistId).replacedAt),
      name: byId.get(s.panelistId).name,
      submitted: Boolean(s.submittedAt),
      conflict: Boolean(s.conflictAt),
      conflictReason: s.conflictReason,
      marks: s.marks || {},
      comments: s.comments || {},
      comment: s.comment,
      enteredBy: s.enteredBy || null,
      enteredAt: s.enteredAt || null,
      changes: (s.changes || []).map((c) => ({ criterionId: c.criterionId, from: c.fromValue, to: c.toValue, reason: c.reason, name: c.panelistName, at: c.changedAt }))
    }));
    const result = rules.resultFor(panel.criteria, rules.assessmentsOf(panel), r, scores, scorersOf(panel, r).length);
    // The signed result sheet behind each assessment mark.
    const assessmentSheets = Object.fromEntries(Object.entries(rules.marksOf(r))
      .map(([id, m]) => [id, { sheetUrl: m.sheetUrl || null, sheetName: m.sheetName || null, by: m.by || null, at: m.at || null }]));
    return {
      roundId: r.id,
      applicationId: r.applicationId,
      candidateId: r.application.candidateId,
      candidateName: r.application.candidate.fullName,
      candidateType: r.application.candidate.candidateType,
      applicationStatus: r.application.status,
      roundNumber: r.roundNumber,
      scheduledDate: r.scheduledDate,
      roundStatus: r.status,
      assessmentSheets,
      // The panelists' signed paper score sheets for this candidate (31 Dec 2026).
      scoreSheetUrl: r.scoreSheetUrl || null,
      scoreSheetName: r.scoreSheetName || null,
      panelReviewNote: r.panelReviewNote,
      panelReviewedAt: r.panelReviewedAt,
      panelReviewedBy: r.panelReviewedBy,
      recordedScore: r.score,
      recommendation: r.recommendation,
      ...result
    };
  });
  return rules.rank(rows);
}

// Candidates the panel has scored whose assessment marks aren't all in, with what is missing.
const missingMarks = (live) => live.filter((r) => !r.insufficient && r.missingAssessments.length)
  .map((r) => `${r.candidateName} (${r.missingAssessments.join(', ')})`);

// What stops the panel closing, worked out from the results.
function closeBlockers(panel, rows) {
  const live = rows.filter(liveRound(panel));
  const notScored = live.filter((r) => r.counted === 0).map((r) => r.candidateName);
  const tooFew = live.filter((r) => r.counted > 0 && r.insufficient).map((r) => r.candidateName);
  const assessments = missingMarks(live);
  const drafts = live.flatMap((r) => r.scores.filter((s) => !s.submitted && !s.conflict).map((s) => `${s.name} (${r.candidateName})`));
  return { notScored, tooFew, assessments, drafts, ...confirmationsOf(panel, live) };
}

// The panelists' final look at the marks entered for them (31 Dec 2026):
// who has marks counting and hasn't confirmed them, and who said something
// is wrong. Only marks the secretary entered ask for it.
function confirmationsOf(panel, live) {
  const entered = new Set(live.flatMap((r) => r.scores.filter((s) => s.submitted && !s.conflict && s.enteredBy).map((s) => s.panelistId)));
  const panelists = panel.panelists.filter((p) => entered.has(p.id));
  return {
    unconfirmed: panelists.filter((p) => !p.marksConfirmedAt && !p.marksQuery).map((p) => p.name),
    queried: panelists.filter((p) => p.marksQuery).map((p) => `${p.name}: "${p.marksQuery}"`)
  };
}

// --- the secretary enters the marks (31 Dec 2026, the director's remarks) ---
// Panelists score the oral interview on paper. The secretary - the chair
// when there is none, HR as a fallback - enters each panelist's marks for
// each candidate from the signed sheets (attached the first time for that
// candidate). Changing marks already entered needs the reason, kept as the
// mark's history. Every change asks that panelist to confirm their marks again.

function readMarks(criteria, input, { partial }) {
  const marks = {};
  for (const c of criteria) {
    const value = input?.[c.id];
    if (value === undefined || value === null || value === '') {
      if (!partial) return { error: `"${c.label}": give a mark` };
      continue;
    }
    if (!rules.validMark(c, value)) return { error: `"${c.label}": a mark from 0 to ${c.maxMarks}` };
    marks[c.id] = Number(value);
  }
  return { marks };
}

const MIN_CHANGE_REASON = 10;
const parseJson = (value) => {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return undefined; }
};

/**
 * Enters one panelist's marks for one candidate - { marks, comment } or
 * { standDown: reason } - with the signed score sheet the first time for the
 * candidate (file). reason: why marks already entered are being changed.
 * Returns { status: 200 } or { status, body }; the caller removes a refused upload.
 */
async function enterPanelistMarks(req, panel, { roundId, panelistId, body = {}, file, byName }) {
  const round = await model.findRound(panel.id, Number(roundId));
  const open = round && (round.status === 'Scheduled' || (panel.reopenedAt && round.status === 'Completed'));
  if (!open) return { status: 404, body: { error: 'That interview is not scored by this panel' } };
  const scorer = scorersOf(panel, round).find((p) => p.id === Number(panelistId));
  if (!scorer) return { status: 404, body: { error: 'That panelist doesn\'t score for this panel' } };
  if (!file && !round.scoreSheetUrl) {
    return { status: 400, body: { error: `Attach the panelists' signed score sheets for ${round.application.candidate.fullName}`, code: 'SHEET_REQUIRED' } };
  }
  // What the panelist before them in this seat submitted stands (seat handovers).
  const holders = seatHolders(panel.panelists, panel.formerPanelists || []);
  const before = round.panelScores.find((s) => s.panelistId !== scorer.id && holders.get(s.panelistId) === scorer.id && (s.submittedAt || s.conflictAt));
  if (before) return { status: 409, body: { error: 'The panelist whose place they took had already scored this candidate - those marks stand', code: 'SEAT_ALREADY_SCORED' } };
  const existing = round.panelScores.find((s) => s.panelistId === scorer.id) || null;
  const now = new Date();
  const standDown = typeof body.standDown === 'string' ? body.standDown.trim().slice(0, 1000) : '';
  let action;
  if (standDown) {
    if (standDown.length < 3) return { status: 400, body: { error: 'Say briefly why they stood down' } };
    await model.saveScore(scorer.id, round.id, { marks: {}, comments: null, comment: null, conflictAt: now, conflictReason: standDown, submittedAt: null, enteredBy: byName, enteredAt: now });
    action = `${scorer.name} recorded as standing down by ${byName}`;
  } else {
    const { marks, error } = readMarks(panel.criteria, parseJson(body.marks), { partial: false });
    if (error) return { status: 400, body: { error } };
    const comment = typeof body.comment === 'string' ? body.comment.trim().slice(0, 4000) || null : null;
    const counted = existing && existing.submittedAt && !existing.conflictAt;
    const changes = counted ? panel.criteria.filter((c) => Number(existing.marks?.[c.id]) !== marks[c.id]) : [];
    if (counted && changes.length) {
      const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 2000) : '';
      if (reason.length < MIN_CHANGE_REASON) {
        return { status: 400, body: { error: `Say why ${scorer.name}'s marks are being changed (10 characters or more)`, code: 'REASON_REQUIRED' } };
      }
      await model.reviseScore(existing.id, marks, changes.map((c) => ({
        criterionId: c.id, fromValue: existing.marks?.[c.id] ?? null, toValue: marks[c.id], reason, panelistName: `${scorer.name} (entered by ${byName})`
      })));
      await model.saveScore(scorer.id, round.id, { comment, enteredBy: byName, enteredAt: now });
    } else {
      await model.saveScore(scorer.id, round.id, {
        marks, comments: null, comment, conflictAt: null, conflictReason: null, submittedAt: existing?.submittedAt && !existing.conflictAt ? existing.submittedAt : now,
        enteredBy: byName, enteredAt: now
      });
    }
    action = `${scorer.name}'s marks ${counted ? (changes.length ? 'changed' : 'entered again') : 'entered'} by ${byName}`;
  }
  if (file) {
    await model.updateRound(round.id, { scoreSheetUrl: fileUrl(file), scoreSheetName: String(file.originalname || 'score-sheets').slice(0, 190) });
    if (round.scoreSheetUrl) await removeUploads(round.scoreSheetUrl);
  }
  // Their marks changed: they look them over again (which answers anything they said was wrong).
  await model.updatePanelist(scorer.id, { marksConfirmedAt: null, marksQuery: null, marksQueriedAt: null });
  await auditService.record({ entityType: 'InterviewRound', entityId: round.id, action, actor: auditService.actorFrom(req) });
  broadcastDashboardEvent('InterviewPanelUpdated', { vacancyId: panel.vacancyId });
  return { status: 200 };
}

// PUT rounds/:roundId/panelists/:panelistId/marks (multipart: marks JSON,
// comment, reason, standDown, sheet) - HR enters a panelist's marks when the
// secretary can't (the secretary does it on their link).
async function recordPanelistMarks(req, res) {
  const panel = await loadPanel(req, res, ['Scoring']).catch((err) => { discard(req.file); throw err; });
  if (!panel) { discard(req.file); return; }
  try {
    const result = await enterPanelistMarks(req, panel, {
      roundId: req.params.roundId, panelistId: req.params.panelistId, body: req.body || {}, file: req.file, byName: hrName(req)
    });
    if (result.status !== 200) { discard(req.file); return res.status(result.status).json(result.body); }
    return get(req, res);
  } catch (err) {
    discard(req.file);
    throw err;
  }
}

// HR sees each panelist's marks once that candidate's panel is done (every
// panelist submitted) - as the panelists do - and everything once closed.
function stateOf(mine) {
  if (!mine) return 'notStarted';
  if (mine.conflict) return 'stoodDown';
  return mine.submitted ? 'submitted' : 'draft';
}

// For whoever enters them: each scorer's entry for one candidate.
function entriesOf(panel, row) {
  return scorersOf(panel, { panelScores: row.scores }).map((p) => {
    const s = seatWork(row.scores, p.id, 'panelistId');
    return {
      panelistId: p.id,
      name: p.name,
      state: stateOf(s),
      marks: s && !s.conflict ? s.marks : {},
      comment: s?.comment || null,
      total: s && !s.conflict ? s.total : null,
      standDownReason: s?.conflict ? s.conflictReason : null,
      enteredBy: s?.enteredBy || null,
      enteredAt: s?.enteredAt || null,
      // Submitted by the panelist this one took over from: it stands.
      inheritedFrom: s?.inherited ? s.name : null
    };
  });
}

function toHrRow(panel, r) {
  const visible = panel.status === 'Closed' || r.panelDone;
  return {
    roundId: r.roundId, applicationId: r.applicationId, candidateName: r.candidateName, candidateType: r.candidateType,
    applicationStatus: r.applicationStatus, roundNumber: r.roundNumber, scheduledDate: r.scheduledDate, roundStatus: r.roundStatus,
    submitted: r.scores.filter((s) => s.submitted && !s.conflict).map((s) => s.name),
    stoodDown: r.scores.filter((s) => s.conflict).map((s) => ({ name: s.name, reason: s.conflictReason })),
    counted: r.counted, panelDone: r.panelDone,
    scores: visible ? r.scores.filter((s) => s.submitted && !s.conflict).map((s) => ({ name: s.name, total: s.total, marks: s.marks, comment: s.comment, changes: s.changes })) : null,
    oral: visible ? r.oral : null, spread: visible ? r.spread : null,
    panelReviewNote: r.panelReviewNote, panelReviewedBy: r.panelReviewedBy, panelReviewedAt: r.panelReviewedAt,
    assessmentMarks: r.assessmentMarks, assessmentSheets: r.assessmentSheets,
    final: visible ? r.final : null, outcome: visible ? r.outcome : null, rank: visible ? r.rank ?? null : null,
    recommendation: r.recommendation,
    // While scoring: each panelist's marks as entered, for HR to enter or correct (31 Dec 2026).
    entries: panel.status === 'Scoring' ? entriesOf(panel, r) : null,
    scoreSheetName: r.scoreSheetName, scoreSheetUrl: r.scoreSheetUrl
  };
}

// --- the nomination (as for the shortlisting committee) ---

async function isDhra(req) {
  if ((ROLE_RANK[req.user.role] || 0) >= ROLE_RANK.Director) return true;
  const delegation = await delegationModel.findActiveForDelegate(req.user.id, new Date());
  if (delegation && (ROLE_RANK[delegation.delegator.role] || 0) >= ROLE_RANK.Director) {
    await delegationModel.logUsage(delegation.id, `${req.method} ${req.originalUrl}`);
    req.actingAsDelegateFor = delegation.delegatorId;
    return true;
  }
  return false;
}

async function memberEditor(req, res, panel) {
  if (panel.status !== 'Setup') return 'hr';
  if (panel.nominationStatus === 'Submitted') {
    if (await isDhra(req)) return 'dhra';
    res.status(409).json({ error: 'The interview panel is with the DHRA for approval - only the DHRA can change it now', code: 'NOMINATION_PENDING' });
    return null;
  }
  return 'hr';
}

async function afterMemberChange(req, panel, editor, action, details) {
  if (panel.status !== 'Setup') return;
  if (editor === 'dhra') {
    await audit(panel.vacancyId, `DHRA ${action}`, req.user.id, { ...details, actingAsId: req.actingAsDelegateFor || null });
  } else if (panel.nominationStatus === 'Approved') {
    await model.update(panel.id, { nominationStatus: 'Draft', nominationDecidedAt: null, nominationDecidedById: null });
    await audit(panel.vacancyId, 'Interview panel nomination reopened by a change to the panel', req.user.id, { action, ...details });
  }
}

// --- handlers ---

async function loadPanel(req, res, allowed) {
  const vacancyId = parseVacancyId(req, res);
  if (!vacancyId) return null;
  const panel = await model.findByVacancy(vacancyId);
  if (!panel) { res.status(404).json({ error: 'This vacancy has no interview panel' }); return null; }
  if (allowed && !allowed.includes(panel.status)) {
    res.status(422).json({ error: panel.status === 'Closed' ? 'The interview panel has closed' : `Not possible while the panel is at "${panel.status}"` });
    return null;
  }
  return panel;
}

// GET - the panel as HR sees it.
// EXCO has approved an interview shortlist for the vacancy (with or without
// changes) - what setting up the panel waits for.
async function excoShortlistDecided(vacancyId) {
  return (await prisma.excoShortlistApproval.count({ where: { vacancyId } })) > 0;
}

async function get(req, res) {
  const vacancyId = parseVacancyId(req, res);
  if (!vacancyId) return;
  const vacancy = await vacancyModel.findById(vacancyId);
  if (!vacancy) return res.status(404).json({ error: 'Vacancy not found' });
  const base = {
    vacancy: { id: vacancy.id, jobRef: vacancy.jobRef, title: vacancy.title, positionsRequired: vacancy.positionsRequired },
    // The panel is set up once EXCO's decision on the shortlist is recorded.
    excoShortlistDecided: await excoShortlistDecided(vacancyId),
    internalDomains: internalDomains(),
    passMark: rules.PASS_MARK,
    minPanelists: rules.MIN_PANELISTS
  };
  let panel = await model.findByVacancy(vacancyId);
  if (!panel) return res.json({ ...base, panel: null, defaultCriteria: rules.defaultCriteria(), defaultAssessments: rules.defaultAssessments() });
  // A round booked while the panel is open is scored by it.
  if (panel.status !== 'Closed') await model.attachRounds(panel.id, vacancyId);

  const rows = await computeResults(panel);
  const peopleIds = [panel.nominationSubmittedById, panel.nominationDecidedById, panel.excoUploadedById].filter(Boolean);
  const people = peopleIds.length ? await prisma.staffUser.findMany({ where: { id: { in: peopleIds } }, select: { id: true, name: true } }) : [];
  const nameOf = (id) => people.find((p) => p.id === id) || null;
  const { panelists, formerPanelists, ...rest } = panel;
  panel = {
    ...rest,
    // Who handed over their place, and every handover asked for (17 Dec 2026).
    formerPanelists: seatHandovers.formerSeats(formerPanelists).map((p) => ({
      ...p, scored: rows.filter((r) => r.scores.some((s) => s.panelistId === p.id && s.submitted)).length
    })),
    handovers: await seatHandovers.forSource('Interview', panel.id),
    nominationSubmittedBy: nameOf(panel.nominationSubmittedById),
    nominationDecidedBy: nameOf(panel.nominationDecidedById),
    excoUploadedBy: nameOf(panel.excoUploadedById),
    nominationSubmittedByYou: Boolean(panel.nominationSubmittedById) && panel.nominationSubmittedById === req.user.id,
    totalMarks: rules.TOTAL_MARKS,
    assessments: rules.assessmentsOf(panel),
    // A substitute's count includes what the panelist before them in the seat submitted.
    panelists: panelists.map((p) => ({
      id: p.id, name: p.name, email: p.email, title: p.title, isChair: p.isChair, isSecretary: p.isSecretary, externalReason: p.externalReason,
      verifiedAt: p.verifiedAt,
      marksConfirmedAt: p.marksConfirmedAt || null, marksQuery: p.marksQuery || null, marksQueriedAt: p.marksQueriedAt || null,
      scored: rows.filter((r) => r.scores.some((s) => (s.seatId ?? s.panelistId) === p.id && s.submitted)).length,
      tookOverFrom: p.replacesId ? (formerPanelists || []).find((f) => f.id === p.replacesId)?.name ?? null : null
    })),
    rounds: rows.map((r) => toHrRow(panel, r)),
    // EXCO's decisions on the interview report, newest first.
    excoDecisions: await excoDecisions.history(vacancyId, 'Interview'),
    blockers: panel.status === 'Scoring' ? closeBlockers(panel, rows) : null
  };
  res.json({ ...base, panel });
}

// POST - sets the panel up with the default score sheet.
async function create(req, res) {
  const vacancyId = parseVacancyId(req, res);
  if (!vacancyId) return;
  const vacancy = await vacancyModel.findById(vacancyId);
  if (!vacancy) return res.status(404).json({ error: 'Vacancy not found' });
  if (['PendingApproval', 'Returned', 'Rejected', 'Closed'].includes(vacancy.status)) {
    return res.status(422).json({ error: 'An interview panel is set up for an approved vacancy that is still recruiting' });
  }
  // The panel follows EXCO's decision on the shortlisting report (15 Dec 2026).
  if (!(await excoShortlistDecided(vacancyId))) {
    return res.status(409).json({
      error: 'The interview panel is set up once EXCO’s decision on the interview shortlist has been recorded',
      code: 'EXCO_SHORTLIST_DECISION_REQUIRED'
    });
  }
  try {
    const assessments = rules.defaultAssessments();
    await model.create({ vacancyId, criteria: rules.defaultCriteria(), assessments, competencyWeight: rules.assessmentsShare(assessments), createdById: req.user.id });
  } catch (err) {
    if (err.code === 'P2002') return res.status(409).json({ error: 'This vacancy already has an interview panel' });
    throw err;
  }
  await audit(vacancyId, 'Interview panel set up', req.user.id, {});
  broadcastDashboardEvent('InterviewPanelUpdated', { vacancyId });
  return get(req, res);
}

// The score sheet (UAT, 14 Dec 2026): the secretary edits it from their link
// - the chair when there is no secretary - and HR can too; it is locked
// before scoring opens (sheetLockedAt), and has to be unlocked to change it.
const sheetEditor = (panelist, panel) => panelist.isSecretary || (panelist.isChair && !panel.panelists.some((p) => p.isSecretary));
// Before scoring opens, the chair's and secretary's links work once the DHRA has approved the panel.
const setupAccess = (panel, panelist) => panel.nominationStatus === 'Approved' && (panelist.isChair || panelist.isSecretary);

/** The sheet fields of `body` as data to save, or { status, error, code }. Throws on a bad sheet. */
function sheetChanges(panel, body) {
  if (panel.status !== 'Setup') return { status: 422, error: 'The score sheet is locked once scoring opens' };
  if (panel.sheetLockedAt) {
    return { status: 409, code: 'SHEET_LOCKED', error: `The score sheet is locked${panel.sheetLockedBy ? ` (by ${panel.sheetLockedBy})` : ''} - unlock it to make changes` };
  }
  const data = {};
  if ('criteria' in body) data.criteria = rules.normalizeCriteria(body.criteria);
  if ('assessments' in body) {
    data.assessments = rules.normalizeAssessments(body.assessments);
  } else if ('competencyWeight' in body) {
    // The single competency assessment of before.
    const w = rules.checkWeight(body.competencyWeight);
    data.assessments = w ? [{ id: 'competency', label: 'Competency assessment', weight: w }] : [];
  }
  if (data.assessments) data.competencyWeight = rules.assessmentsShare(data.assessments);
  return { data };
}

/** Locks (lock true) or unlocks the score sheet in Setup. Returns { status, body? }. */
async function setSheetLock(panel, lock, { byName, staffId = null }) {
  if (panel.status !== 'Setup') return { status: 422, body: { error: 'The score sheet was locked when scoring opened' } };
  if (lock) {
    try {
      rules.normalizeCriteria(panel.criteria);
    } catch (err) {
      return { status: 422, body: { error: `${err.message} - fix the score sheet before locking it` } };
    }
  }
  const moved = await model.move(panel.id, { status: 'Setup', sheetLockedAt: lock ? null : { not: null } },
    lock ? { sheetLockedAt: new Date(), sheetLockedBy: byName } : { sheetLockedAt: null, sheetLockedBy: null });
  if (moved.count === 0) return { status: 409, body: { error: lock ? 'The score sheet is already locked' : 'The score sheet is not locked' } };
  await audit(panel.vacancyId, `Interview score sheet ${lock ? 'locked' : 'unlocked'} by ${byName}`, staffId, lock ? { criteria: panel.criteria, assessments: rules.assessmentsOf(panel) } : {});
  broadcastDashboardEvent('InterviewPanelUpdated', { vacancyId: panel.vacancyId });
  return { status: 200 };
}

const hrName = (req) => `${req.user.name || 'HR'} (HR)`;

// POST / DELETE sheet/lock - HR locks or unlocks the score sheet (the secretary does it from their link).
async function lockSheet(req, res) {
  const panel = await loadPanel(req, res, ['Setup']);
  if (!panel) return;
  const result = await setSheetLock(panel, req.method !== 'DELETE', { byName: hrName(req), staffId: req.user.id });
  if (result.status !== 200) return res.status(result.status).json(result.body);
  return get(req, res);
}

// PATCH - the score sheet and the other assessments (Setup, unlocked), the
// access end (until closed).
async function update(req, res) {
  const panel = await loadPanel(req, res, ['Setup', 'Scoring']);
  if (!panel) return;
  const data = {};
  try {
    if ('criteria' in req.body || 'assessments' in req.body || 'competencyWeight' in req.body) {
      const sheet = sheetChanges(panel, req.body);
      if (sheet.error) return res.status(sheet.status).json({ error: sheet.error, ...(sheet.code ? { code: sheet.code } : {}) });
      Object.assign(data, sheet.data);
    }
    if ('accessExpiresAt' in req.body) {
      const d = req.body.accessExpiresAt ? new Date(req.body.accessExpiresAt) : null;
      if (d && Number.isNaN(d.getTime())) return res.status(400).json({ error: 'Invalid access end date' });
      if (d && d <= new Date()) return res.status(400).json({ error: 'The access end must be in the future' });
      data.accessExpiresAt = d;
    }
  } catch (err) {
    return sendError(res, err, 400);
  }
  await model.update(panel.id, data);
  if ('criteria' in data || 'assessments' in data) {
    await audit(panel.vacancyId, 'Interview score sheet edited', req.user.id, { criteria: data.criteria, assessments: data.assessments });
  }
  return get(req, res);
}

const isInternalEmail = (email) => internalDomains().includes(email.split('@')[1]);

// Who may sit on the panel: anyone at UCAA; someone from outside with the
// reason; never an applicant for the vacancy.
async function panelistRules(panel, email, externalReasonInput) {
  const applicant = await prisma.application.findFirst({
    where: { vacancyId: panel.vacancyId, status: { not: 'Draft' }, candidate: { email } }, select: { id: true }
  });
  if (applicant) return { status: 422, code: 'PANELIST_IS_APPLICANT', error: 'This person has applied for this vacancy, so they cannot sit on its interview panel' };
  if (isInternalEmail(email)) return { externalReason: null };
  const reason = typeof externalReasonInput === 'string' ? externalReasonInput.trim().slice(0, 2000) : '';
  if (reason.length < MIN_REASON) {
    return {
      status: 422, code: 'EXTERNAL_REASON_REQUIRED',
      error: 'This is not a UCAA address. A panelist from outside UCAA is a special case - give the reason they are needed.'
    };
  }
  return { externalReason: reason };
}

const cleanTitle = (value) => (typeof value === 'string' ? value.trim().slice(0, 190) || null : null);

// POST panelists
async function addPanelist(req, res) {
  const panel = await loadPanel(req, res, ['Setup']);
  if (!panel) return;
  const editor = await memberEditor(req, res, panel);
  if (!editor) return;
  const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (name.length < 2) return res.status(400).json({ error: 'Enter the panelist\'s name' });
  if (!validateEmail(email)) return res.status(400).json({ error: 'Enter a valid email - the panelist\'s private link is sent there' });
  if (panel.panelists.some((p) => p.email.toLowerCase() === email)) return res.status(409).json({ error: 'This person is already on the panel' });
  const check = await panelistRules(panel, email, req.body.externalReason);
  if (check.error) return res.status(check.status).json({ error: check.error, code: check.code });
  if (req.body.isChair) await model.clearChair(panel.id);
  await model.createPanelist({
    panelId: panel.id, name, email, title: cleanTitle(req.body.title), isChair: Boolean(req.body.isChair), token: newToken(), externalReason: check.externalReason
  });
  if (check.externalReason) await audit(panel.vacancyId, 'External interview panelist added', req.user.id, { name, email, reason: check.externalReason });
  await afterMemberChange(req, panel, editor, 'added an interview panelist', { name, email, isChair: Boolean(req.body.isChair) });
  return get(req, res);
}

async function loadPanelist(req, res, allowed) {
  const panel = await loadPanel(req, res, allowed);
  if (!panel) return {};
  const panelist = panel.panelists.find((p) => p.id === Number(req.params.panelistId));
  if (!panelist) { res.status(404).json({ error: 'Panelist not found' }); return {}; }
  return { panel, panelist };
}

// PATCH panelist - name, email, title and the secretary in Setup; the chair until closed.
async function updatePanelist(req, res) {
  const { panel, panelist } = await loadPanelist(req, res, ['Setup', 'Scoring']);
  if (!panelist) return;
  const editor = await memberEditor(req, res, panel);
  if (!editor) return;
  const data = {};
  if ('name' in req.body || 'email' in req.body || 'title' in req.body) {
    if (panel.status !== 'Setup') return res.status(422).json({ error: 'Panelists can only be edited before scoring opens' });
    if ('name' in req.body) {
      const name = String(req.body.name || '').trim();
      if (name.length < 2) return res.status(400).json({ error: 'Enter the panelist\'s name' });
      data.name = name;
    }
    if ('title' in req.body) data.title = cleanTitle(req.body.title);
    if ('email' in req.body) {
      const email = String(req.body.email || '').trim().toLowerCase();
      if (!validateEmail(email)) return res.status(400).json({ error: 'Enter a valid email' });
      if (panel.panelists.some((p) => p.id !== panelist.id && p.email.toLowerCase() === email)) return res.status(409).json({ error: 'This person is already on the panel' });
      const check = await panelistRules(panel, email, req.body.externalReason ?? panelist.externalReason);
      if (check.error) return res.status(check.status).json({ error: check.error, code: check.code });
      data.email = email;
      data.externalReason = check.externalReason;
    }
  }
  // The secretary scores nobody, so who it is is settled before scoring opens.
  const secretaryChange = (typeof req.body.isSecretary === 'boolean' && req.body.isSecretary !== panelist.isSecretary)
    || (req.body.isChair === true && panelist.isSecretary);
  if (secretaryChange && panel.status !== 'Setup') {
    return res.status(422).json({ error: 'The secretary doesn\'t score candidates, so the secretary can only be changed before scoring opens' });
  }
  if (req.body.isChair === true) {
    await model.clearChair(panel.id);
    data.isChair = true;
    data.isSecretary = false;
  }
  if (typeof req.body.isSecretary === 'boolean' && !data.isChair) {
    if (req.body.isSecretary && panelist.isChair) return res.status(422).json({ error: 'The chair cannot also be the secretary - choose another panelist' });
    if (req.body.isSecretary) await model.clearSecretary(panel.id);
    if (req.body.isSecretary !== panelist.isSecretary) data.isSecretary = req.body.isSecretary;
  }
  await model.updatePanelist(panelist.id, data);
  if (Object.keys(data).length) {
    await afterMemberChange(req, panel, editor, data.email || data.name ? 'replaced or edited an interview panelist' : data.isChair ? 'changed the panel chair' : 'changed the panel secretary',
      { panelistId: panelist.id, before: { name: panelist.name, email: panelist.email }, after: { name: data.name ?? panelist.name, email: data.email ?? panelist.email } });
  }
  return get(req, res);
}

async function removePanelist(req, res) {
  const { panel, panelist } = await loadPanelist(req, res, ['Setup']);
  if (!panelist) return;
  const editor = await memberEditor(req, res, panel);
  if (!editor) return;
  await model.deletePanelist(panelist.id);
  await afterMemberChange(req, panel, editor, 'removed an interview panelist', { panelistId: panelist.id, name: panelist.name, email: panelist.email });
  return get(req, res);
}

// POST panelist link - a fresh link (the old one stops working), emailed and returned.
async function reissueLink(req, res) {
  const { panel, panelist } = await loadPanelist(req, res, ['Setup', 'Scoring']);
  if (!panelist) return;
  if (panel.status === 'Setup' && !setupAccess(panel, panelist)) {
    return res.status(422).json({ error: 'Before scoring opens only the chair and the secretary have a link, once the DHRA has approved the panel' });
  }
  const updated = await model.updatePanelist(panelist.id, { token: newToken() });
  const vacancy = await vacancyModel.findById(panel.vacancyId);
  const emailed = await emailPanelist(updated, vacancy, panel, { setup: panel.status === 'Setup' });
  res.status(201).json({ url: linkFor(updated), emailed });
}

// Checks shared by submitting the nomination and approving it.
function nominationProblem(panel) {
  if (panel.panelists.filter((p) => !p.isSecretary).length < rules.MIN_PANELISTS) {
    return `The panel needs at least ${rules.MIN_PANELISTS} panelists who score candidates - the secretary doesn't score`;
  }
  if (panel.panelists.filter((p) => p.isChair).length !== 1) return 'Choose a chair';
  return null;
}

// POST nomination/submit - HR sends the panel to the DHRA.
async function submitNomination(req, res) {
  const panel = await loadPanel(req, res, ['Setup']);
  if (!panel) return;
  if (!['Draft', 'Returned'].includes(panel.nominationStatus)) {
    return res.status(409).json({ error: panel.nominationStatus === 'Approved' ? 'The DHRA has already approved this panel' : 'The panel is already with the DHRA' });
  }
  const problem = nominationProblem(panel);
  if (problem) return res.status(422).json({ error: problem });
  const moved = await model.move(panel.id, { nominationStatus: panel.nominationStatus }, {
    nominationStatus: 'Submitted', nominationSubmittedAt: new Date(), nominationSubmittedById: req.user.id, nominationReturnReason: null, nominationDecidedAt: null, nominationDecidedById: null
  });
  if (moved.count === 0) return res.status(409).json({ error: 'The nomination changed meanwhile - reload and try again' });
  const vacancy = await vacancyModel.findById(panel.vacancyId);
  await audit(panel.vacancyId, 'Interview panel submitted to the DHRA', req.user.id, { panelists: panel.panelists.map((p) => ({ name: p.name, email: p.email, isChair: p.isChair, isSecretary: p.isSecretary })) });
  await approvalNotices.notifyApprovers('interviewPanel', {
    taskId: panel.id,
    vacancyId: panel.vacancyId,
    excludeIds: [req.user.id],
    message: `${req.user.name || 'HR'} submitted the interview panel for ${vacancy.jobRef} ${vacancy.title} (${panel.panelists.length} panelists) for your approval.`
  });
  broadcastDashboardEvent('InterviewPanelUpdated', { vacancyId: panel.vacancyId });
  return get(req, res);
}

async function decideNomination(req, res, outcome) {
  const panel = await loadPanel(req, res, ['Setup']);
  if (!panel) return;
  if (panel.nominationStatus !== 'Submitted') return res.status(409).json({ error: 'There is no interview panel waiting for approval' });
  if (panel.nominationSubmittedById === req.user.id
    || (req.actingAsDelegateFor && panel.nominationSubmittedById === req.actingAsDelegateFor)) {
    return res.status(403).json({ error: 'You submitted this panel - another Director must decide it', code: 'SELF_APPROVAL' });
  }
  const reason = typeof req.body.reason === 'string' ? req.body.reason.trim().slice(0, 2000) : '';
  if (outcome === 'Returned' && reason.length < MIN_REASON) return res.status(400).json({ error: 'Say why the panel is returned (10 characters or more)' });
  if (outcome === 'Approved') {
    const problem = nominationProblem(panel);
    if (problem) return res.status(422).json({ error: problem });
  }
  const moved = await model.move(panel.id, { nominationStatus: 'Submitted' }, {
    nominationStatus: outcome, nominationDecidedAt: new Date(), nominationDecidedById: req.user.id, nominationReturnReason: outcome === 'Returned' ? reason : null
  });
  if (moved.count === 0) return res.status(409).json({ error: 'Someone else has already decided this panel' });
  const vacancy = await vacancyModel.findById(panel.vacancyId);
  await audit(panel.vacancyId, outcome === 'Approved' ? 'Interview panel approved by the DHRA' : 'Interview panel returned by the DHRA', req.user.id, {
    reason: reason || undefined, actingAsId: req.actingAsDelegateFor || null,
    panelists: panel.panelists.map((p) => ({ name: p.name, email: p.email, isChair: p.isChair, isSecretary: p.isSecretary }))
  });
  // The chair and the secretary get their links now: the secretary locks the
  // score sheet, the chair opens scoring (UAT, 14 Dec 2026).
  if (outcome === 'Approved') {
    for (const p of panel.panelists.filter((x) => x.isChair || x.isSecretary)) await emailPanelist(p, vacancy, panel, { setup: true });
  }
  if (panel.nominationSubmittedById) {
    await notify(panel.nominationSubmittedById, 'InterviewPanelDecided', panel.id, outcome === 'Approved'
      ? `The DHRA approved the interview panel for ${vacancy.jobRef} ${vacancy.title}. The secretary now locks the score sheet, and the chair (or you) opens scoring.`
      : `The DHRA returned the interview panel for ${vacancy.jobRef} ${vacancy.title}: ${reason}`).catch(() => {});
  }
  broadcastDashboardEvent('InterviewPanelUpdated', { vacancyId: panel.vacancyId });
  return get(req, res);
}

const approveNomination = (req, res) => decideNomination(req, res, 'Approved');
const returnNomination = (req, res) => decideNomination(req, res, 'Returned');

// GET nominations/pending - every interview panel waiting for the DHRA.
async function pendingNominations(req, res) {
  const excluded = await conflictOfInterest.conflictedVacancyIds(req);
  const rows = await prisma.interviewPanel.findMany({
    where: { nominationStatus: 'Submitted', ...(excluded.length ? { vacancyId: { notIn: excluded } } : {}) },
    include: {
      vacancy: { select: { id: true, jobRef: true, title: true, department: { select: { name: true } } } },
      panelists: { select: { id: true, name: true, email: true, title: true, isChair: true, isSecretary: true, externalReason: true }, orderBy: [{ isChair: 'desc' }, { id: 'asc' }] }
    },
    orderBy: { nominationSubmittedAt: 'asc' }
  });
  const submitters = await prisma.staffUser.findMany({ where: { id: { in: rows.map((r) => r.nominationSubmittedById).filter(Boolean) } }, select: { id: true, name: true } });
  res.json(rows.map((r) => ({
    panelId: r.id, vacancy: r.vacancy, panelists: r.panelists, submittedAt: r.nominationSubmittedAt,
    submittedBy: submitters.find((p) => p.id === r.nominationSubmittedById) || null
  })));
}

// Opening scoring - HR's, or the chair's on their link (UAT, 14 Dec 2026):
// needs the score sheet locked; takes on the booked interviews and sends the
// panelists their links. Returns { status, body }.
async function openScoringFor(req, panel, { staffId = null, byName = null } = {}) {
  const refuse = (status, error, code) => ({ status, body: { error, ...(code ? { code } : {}) } });
  const problem = nominationProblem(panel);
  if (problem) return refuse(422, problem);
  try {
    rules.normalizeCriteria(panel.criteria);
  } catch (err) {
    return refuse(422, err.message);
  }
  if (panel.nominationStatus !== 'Approved') return refuse(422, 'The DHRA must approve the interview panel before scoring opens', 'NOMINATION_NOT_APPROVED');
  if (!panel.sheetLockedAt) return refuse(422, 'The secretary (or HR) must lock the score sheet before scoring opens', 'SHEET_NOT_LOCKED');
  const applicant = await conflictOfInterest.applicantAmong(panel.vacancyId, panel.panelists);
  if (applicant) return refuse(422, `${applicant.name} has applied for this vacancy since being nominated - take them off the panel first`, 'PANELIST_IS_APPLICANT');
  const moved = await model.move(panel.id, { status: 'Setup' }, { status: 'Scoring', scoringOpenedAt: new Date(), scoringOpenedById: staffId });
  if (moved.count === 0) return refuse(409, 'Scoring has already been opened');
  // Viewing the panel already attaches booked rounds, so report them all.
  await model.attachRounds(panel.id, panel.vacancyId);
  const interviews = await model.countRounds(panel.id);
  const vacancy = await vacancyModel.findById(panel.vacancyId);
  const links = [];
  for (const p of panel.panelists) {
    const emailed = await emailPanelist(p, vacancy, panel);
    links.push({ panelistId: p.id, name: p.name, emailed, url: emailed ? undefined : linkFor(p) });
  }
  await audit(panel.vacancyId, byName ? `Interview panel scoring opened by ${byName}` : 'Interview panel scoring opened', staffId, { panelists: panel.panelists.length, interviews });
  broadcastDashboardEvent('InterviewPanelUpdated', { vacancyId: panel.vacancyId });
  return { status: 200, body: { interviews, links } };
}

// POST open - HR opens scoring (the chair can, from their link).
async function openScoring(req, res) {
  const panel = await loadPanel(req, res, ['Setup']);
  if (!panel) return;
  const result = await openScoringFor(req, panel, { staffId: req.user.id });
  res.status(result.status).json(result.body);
}

function discard(file) {
  if (file?.path) fs.promises.rm(file.path, { force: true }).catch(() => {});
}

/**
 * Enters one candidate's mark for one of the final interview's other
 * assessments (15 Dec 2026), with the signed result sheet - required the
 * first time, a new one replacing it. The secretary's link and HR both come
 * here. While scoring is open, for a candidate on the panel's list.
 * Returns { status: 200 } or { status, body }; the caller removes a refused upload.
 */
async function enterAssessmentMark(req, panel, { roundId, assessmentId, value, file, byName, staffId = null }) {
  const assessment = rules.assessmentsOf(panel).find((a) => a.id === assessmentId);
  if (!assessment) return { status: 404, body: { error: 'This panel has no such assessment' } };
  const round = await model.findRound(panel.id, Number(roundId));
  const open = round && (round.status === 'Scheduled' || (panel.reopenedAt && round.status === 'Completed'));
  if (!open) return { status: 404, body: { error: 'That interview is not scored by this panel' } };
  const mark = rules.readAssessmentMark(value);
  if (mark == null) return { status: 400, body: { error: `The ${assessment.label} mark must be a number from 0 to 100` } };
  const marks = rules.marksOf(round);
  const before = marks[assessment.id] || null;
  if (!file && !before?.sheetUrl) {
    return { status: 400, body: { error: `Attach the signed ${assessment.label} result sheet`, code: 'SHEET_REQUIRED' } };
  }
  const now = new Date();
  marks[assessment.id] = {
    mark,
    sheetUrl: file ? fileUrl(file) : before.sheetUrl,
    sheetName: file ? String(file.originalname || 'result-sheet').slice(0, 190) : before.sheetName,
    by: byName, byStaffId: staffId, at: now.toISOString()
  };
  const data = { assessmentMarks: marks };
  await model.updateRound(round.id, data);
  if (file && before?.sheetUrl) await removeUploads(before.sheetUrl);
  await auditService.record({
    entityType: 'InterviewRound', entityId: round.id,
    action: `${assessment.label} mark ${before?.mark == null ? 'recorded' : 'corrected'} by ${byName}`,
    actor: auditService.actorFrom(req), before: { [assessment.label]: before?.mark ?? null }, after: { [assessment.label]: mark }, fields: [assessment.label]
  });
  broadcastDashboardEvent('InterviewPanelUpdated', { vacancyId: panel.vacancyId });
  return { status: 200 };
}

// PUT rounds/:roundId/assessments/:assessmentId (multipart: score, sheet) -
// HR enters a mark when the secretary can't (the secretary does it on their link).
async function recordAssessment(req, res) {
  const panel = await loadPanel(req, res, ['Scoring']).catch((err) => { discard(req.file); throw err; });
  if (!panel) { discard(req.file); return; }
  try {
    const result = await enterAssessmentMark(req, panel, {
      roundId: req.params.roundId, assessmentId: req.params.assessmentId, value: req.body.score, file: req.file, byName: hrName(req), staffId: req.user.id
    });
    if (result.status !== 200) { discard(req.file); return res.status(result.status).json(result.body); }
    return get(req, res);
  } catch (err) {
    discard(req.file);
    throw err;
  }
}

// Closing - HR's close, or the chair's or secretary's on their link: writes
// every result onto its interview round, as recording results from a paper
// sheet did: the round Completed with the final score and verdict, the
// application Interviewed. Nobody is told yet: a candidate below 70 is
// rejected when EXCO approves the interview report (decideExco) and thanked
// once the job is closed (heldRegretService). All or nothing. Returns
// { status: 200 } or { status, body } for the caller to send.
async function closePanel(req, panel, { force = false, staffId = null, byName = null } = {}) {
  await model.attachRounds(panel.id, panel.vacancyId);
  const rows = await computeResults(panel);
  const b = closeBlockers(panel, rows);
  const problems = [
    b.notScored.length && `not scored yet - score them, or mark the interview as a no-show or cancel it: ${b.notScored.join(', ')}`,
    b.tooFew.length && `scored by fewer than ${rules.MIN_SCORES} panelists: ${b.tooFew.join(', ')}`,
    b.assessments.length && `assessment marks still to enter: ${b.assessments.join('; ')}`
  ].filter(Boolean);
  if (problems.length) return { status: 422, body: { error: `The panel can't close yet. ${problems.join('. ')}.`, code: 'PANEL_NOT_READY', blockers: b } };
  if (b.drafts.length && !force) {
    return {
      status: 409,
      body: { error: `Some marks were saved but never submitted, so they won't count: ${b.drafts.join(', ')}`, code: 'SCORES_NOT_SUBMITTED', drafts: b.drafts }
    };
  }
  // Every panelist has looked over the marks entered for them (31 Dec 2026).
  if ((b.unconfirmed.length || b.queried.length) && !force) {
    const said = [
      b.unconfirmed.length && `still to confirm the marks entered for them: ${b.unconfirmed.join(', ')}`,
      b.queried.length && `said something is wrong with their marks: ${b.queried.join('; ')}`
    ].filter(Boolean).join('. ');
    return { status: 409, body: { error: `Not every panelist has confirmed their marks - ${said}.`, code: 'MARKS_NOT_CONFIRMED', unconfirmed: b.unconfirmed, queried: b.queried } };
  }
  const live = rows.filter(liveRound(panel)).sort((x, y) => x.applicationId - y.applicationId || x.roundNumber - y.roundNumber);
  const now = new Date();
  const reinstated = [];
  try {
    await prisma.$transaction(async (tx) => {
      const moved = await tx.interviewPanel.updateMany({
        where: { id: panel.id, status: 'Scoring' },
        data: { status: 'Closed', closedAt: now, closedById: staffId, reopenedAt: null, reopenReason: null }
      });
      if (moved.count === 0) throw Object.assign(new Error('The panel has already been closed'), { status: 409 });
      for (const r of live) {
        const recommendation = rules.verdictFor(r.final);
        if (r.roundStatus === 'Completed') {
          // After EXCO's review: the new result replaces the old, and a
          // candidate whose verdict changed moves with it.
          await tx.interviewRound.updateMany({
            where: { id: r.roundId, status: 'Completed' },
            data: { score: r.final, oralScore: r.oral, recommendation, conductedById: staffId, resultsRecordedAt: now }
          });
          const app = await tx.application.findUnique({ where: { id: r.applicationId }, select: { status: true, rejectionReason: true } });
          // A candidate now below the pass mark stays Interviewed, like any
          // other fail, until EXCO decides on the report. One the panel
          // rejected at an earlier close (before 15 Dec 2026, when closing
          // still told them) and who now passes goes forward again.
          if (recommendation === 'Shortlist' && app?.status === 'Rejected' && app.rejectionReason === PANEL_REASON) {
            await tx.application.update({
              where: { id: r.applicationId },
              data: { status: 'Interviewed', rejectedAt: null, rejectedById: null, rejectionReason: null, statusBeforeRejection: null, rankVersion: { increment: 1 } }
            });
            reinstated.push(r);
          }
          continue;
        }
        const done = await tx.interviewRound.updateMany({
          where: { id: r.roundId, status: 'Scheduled' },
          data: { status: 'Completed', completedAt: now, score: r.final, oralScore: r.oral, recommendation, conductedById: staffId, resultsRecordedAt: now }
        });
        if (done.count === 0) throw Object.assign(new Error(`${r.candidateName}'s interview was changed meanwhile - reload and try again`), { status: 409 });
        // The latest round that went ahead speaks for the candidate (as in
        // interviewController.recordResults).
        const later = await tx.interviewRound.findFirst({
          where: { applicationId: r.applicationId, roundNumber: { gt: r.roundNumber }, status: { notIn: ['Cancelled', 'NoShow'] } }, select: { id: true }
        });
        if (later) continue;
        const application = await tx.application.findUnique({ where: { id: r.applicationId }, select: { status: true } });
        if (!FINALIZABLE_STATUSES.includes(application?.status)) {
          throw Object.assign(new Error(`${r.candidateName}'s application is at "${application?.status}" and can no longer take interview results`), { status: 409 });
        }
        // Below the pass mark too: rejected and told only once EXCO has
        // decided on the interview report (decideExco).
        await tx.application.update({ where: { id: r.applicationId }, data: { status: 'Interviewed' } });
      }
    }, { timeout: 30000, maxWait: 5000 });
  } catch (err) {
    if (err.status === 409) return { status: 409, body: { error: err.message } };
    throw err;
  }
  const vacancy = await vacancyModel.findById(panel.vacancyId);
  // Passed on the panel's review after EXCO sent it back, having been told they had not.
  for (const r of reinstated) {
    await notifyCandidate(r.candidateId, 'ApplicationReinstated',
      `Your application for "${vacancy.title}" is going forward again following a review of the interview results. HR will be in touch about the next step.`)
      .catch((err) => console.error(`Reinstatement notice to candidate ${r.candidateId} failed:`, err));
  }
  const actor = auditService.actorFrom(req);
  await auditService.recordMany(live.map((r) => ({
    entityType: 'Application', entityId: r.applicationId, actor,
    action: `Interview results recorded by the interview panel: ${rules.verdictFor(r.final)}`,
    after: { score: r.final, oralScore: r.oral, assessmentMarks: r.assessmentMarks, recommendation: rules.verdictFor(r.final) },
    fields: ['score', 'oralScore', 'assessmentMarks', 'recommendation'], details: { interviewRoundId: r.roundId }
  })));
  await audit(panel.vacancyId, byName ? `Interview panel closed by ${byName}` : 'Interview panel closed', staffId, {
    results: live.map((r) => ({ applicationId: r.applicationId, roundId: r.roundId, oral: r.oral, assessmentMarks: r.assessmentMarks, final: r.final, rank: r.rank ?? null })),
    notCounted: b.drafts
  });
  // The report is frozen and every panelist asked to sign it (17 Dec 2026).
  await signing.afterClose({
    kind: 'Interview', sourceId: panel.id, vacancyId: panel.vacancyId,
    make: () => documents.interviewReport(panel.vacancyId),
    people: new Map([...(panel.panelists || []), ...(panel.formerPanelists || [])].map((p) => [`interview:${p.id}`, p])),
    email: (p) => emailPanelist(p, vacancy, panel, { signReport: true })
  });
  // The report is the DHRA's to present to EXCO (an Inbox item for Directors).
  await approvalNotices.notifyApprovers('presentInterviewReport', {
    taskId: panel.vacancyId,
    vacancyId: panel.vacancyId,
    message: `The interview panel for ${approvalNotices.vacancyName(vacancy)} has closed. Its report, with the proposed merit list, is ready for you to present to EXCO. `
      + "HR records EXCO's decision with the final report and EXCO's minute."
  });
  broadcastDashboardEvent('InterviewPanelUpdated', { vacancyId: panel.vacancyId });
  broadcastDashboardEvent('InterviewRecommendation', { vacancyId: panel.vacancyId });
  return { status: 200 };
}

// POST close { force } - HR closes the panel (Senior HR Officer+). The chair
// or secretary can close it from their own link too (UAT, 14 Dec 2026 -
// interviewPanelistController.close), never with force.
async function close(req, res) {
  const panel = await loadPanel(req, res, ['Scoring']);
  if (!panel) return;
  const result = await closePanel(req, panel, { force: req.body?.force === true, staffId: req.user.id });
  if (result.status !== 200) return res.status(result.status).json(result.body);
  return get(req, res);
}

// POST exco-decision (multipart: document, decision Approved |
// ApprovedWithChanges | Rejected, excoReference, approvedOn, comments,
// struckOff = JSON application ids EXCO did not approve for appointment,
// order = JSON application ids in EXCO's order of appointment, reorderReason,
// nextStep after a rejection: ReopenPanel | EndRecruitment). EXCO's decision
// on the interview report (UAT, 8 Dec 2026), kept as an ExcoDecision. An
// approval (with or without changes) is what the merit list waits for; a
// changed order is recorded with EXCO's reason and the merit list follows it.
async function decideExco(req, res) {
  const panel = await loadPanel(req, res).catch((err) => { discard(req.file); throw err; });
  if (!panel) { discard(req.file); return; }
  try {
    if (panel.status !== 'Closed') { discard(req.file); return res.status(422).json({ error: 'Close the interview panel and print its report first' }); }
    if (panel.excoDocumentUrl) { discard(req.file); return res.status(409).json({ error: 'EXCO has already approved the interview report' }); }
    let input;
    let doc;
    try {
      input = excoDecisions.parse('Interview', req.body);
      doc = await excoDecisions.evidence(req, input);
    } catch (err) {
      discard(req.file);
      return sendError(res, err, 400);
    }
    const vacancy = await vacancyModel.findById(panel.vacancyId);
    const base = {
      vacancyId: panel.vacancyId, report: 'Interview', decision: input.decision, excoReference: input.excoReference, decidedOn: input.decidedOn,
      comments: input.comments, nextStep: input.nextStep, ...doc, recordedById: req.user.id
    };
    const actor = auditService.actorFrom(req);

    if (input.decision === 'Rejected') {
      if (input.nextStep === 'EndRecruitment') {
        // Checked before anything is recorded, so a refusal leaves no decision behind.
        try {
          await excoDecisions.assertCanEnd(vacancy);
        } catch (err) {
          discard(req.file);
          return sendError(res, err, 400);
        }
        await excoDecisions.record(prisma, base);
        try {
          await excoDecisions.endRecruitment(vacancy, `EXCO rejected the interview report${input.excoReference ? ` (${input.excoReference})` : ''}: ${input.comments}`, req);
        } catch (err) {
          return sendError(res, err, 400);
        }
      } else {
        // Back to the panel to review its scores: scoring opens again, any
        // panelist may change their submitted marks (with a reason), and the
        // chair confirms anything still far apart afresh.
        const reopened = await prisma.$transaction(async (tx) => {
          const moved = await tx.interviewPanel.updateMany({
            where: { id: panel.id, status: 'Closed', excoDocumentUrl: null },
            data: { status: 'Scoring', reopenedAt: new Date(), reopenReason: input.comments, closedAt: null, closedById: null }
          });
          if (moved.count === 0) return false;
          await tx.interviewRound.updateMany({ where: { panelId: panel.id }, data: { panelReviewNote: null, panelReviewedAt: null, panelReviewedBy: null, panelReviewRequiredAt: null } });
          await excoDecisions.record(tx, base);
          return true;
        });
        if (!reopened) return res.status(409).json({ error: 'The panel changed meanwhile - reload and try again' });
        for (const p of panel.panelists) await emailPanelist(p, vacancy, panel, { reopenReason: input.comments });
      }
      await audit(panel.vacancyId, 'EXCO rejected the interview report', req.user.id, { nextStep: input.nextStep, excoReference: input.excoReference, comments: input.comments });
      await excoDecisions.announce(vacancy, 'Interview', 'Rejected', input.nextStep === 'EndRecruitment'
        ? 'The recruitment has been ended; the vacancy can be readvertised.'
        : 'The interview panel has been reopened to review its scores.');
      broadcastDashboardEvent('InterviewPanelUpdated', { vacancyId: panel.vacancyId });
      res.status(201);
      return get(req, res);
    }

    // Who the panel passed, in the panel's order (highest final score first).
    const rounds = await model.findRounds(panel.id);
    // Who it didn't: still Interviewed (the panel's close told nobody), their
    // latest round the panel scored a fail. EXCO's approval settles them.
    const latest = new Map();
    for (const r of rounds.filter((x) => x.status === 'Completed')) {
      if ((latest.get(r.applicationId)?.roundNumber ?? 0) < r.roundNumber) latest.set(r.applicationId, r);
    }
    const failed = [...latest.values()]
      .filter((r) => r.recommendation === 'Reject' && r.application.status === 'Interviewed')
      .map((r) => ({ applicationId: r.applicationId, candidateName: r.application.candidate.fullName, candidateId: r.application.candidateId }));
    const passed = rounds
      .filter((r) => r.status === 'Completed' && r.recommendation === 'Shortlist' && r.application.status === 'Interviewed')
      .sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || a.id - b.id);
    const byApp = new Map(passed.map((r) => [r.applicationId, r]));
    if (input.struckOff.some((id) => !byApp.has(id))) return res.status(422).json({ error: 'Only candidates the panel passed can be struck off' });
    const remaining = passed.filter((r) => !input.struckOff.includes(r.applicationId)).map((r) => r.applicationId);
    if (passed.length && remaining.length === 0) {
      return res.status(422).json({ error: 'EXCO struck off everyone the panel passed - record the decision as Rejected instead, and choose what happens next' });
    }
    const order = input.order.length ? input.order : remaining;
    if (order.length !== remaining.length || !remaining.every((id) => order.includes(id))) {
      return res.status(400).json({ error: 'EXCO’s order must list every candidate it approved, once each', code: 'ORDER_INVALID' });
    }
    const name = (id) => byApp.get(id)?.application.candidate.fullName;
    const reordered = order
      .map((id, i) => ({ applicationId: id, candidateName: name(id), panelRank: remaining.indexOf(id) + 1, excoRank: i + 1 }))
      .filter((x) => x.panelRank !== x.excoRank);
    const struck = input.struckOff.map((id) => ({ applicationId: id, candidateName: name(id), candidateId: byApp.get(id).application.candidateId }));
    if (input.decision === 'Approved' && reordered.length) return res.status(400).json({ error: 'A changed order means EXCO approved with changes' });
    if (input.decision === 'ApprovedWithChanges' && !struck.length && !reordered.length) {
      return res.status(400).json({ error: 'Nothing was changed - record the decision as Approved, or mark who EXCO struck off or how it reordered them' });
    }
    if (reordered.length && (!input.reorderReason || input.reorderReason.length < excoDecisions.MIN_REASON)) {
      return res.status(400).json({ error: 'Record EXCO’s reason for changing the order of appointment (10 characters or more)', code: 'REORDER_REASON_REQUIRED' });
    }
    const now = new Date();
    const changes = (struck.length || reordered.length)
      ? { struckOff: struck.map(({ candidateId, ...s }) => s), reordered, order, reorderReason: reordered.length ? input.reorderReason : null }
      : { order };
    let merit = { primaryCount: 0, reserveCount: 0 };
    const ok = await prisma.$transaction(async (tx) => {
      const moved = await tx.interviewPanel.updateMany({
        where: { id: panel.id, status: 'Closed', excoDocumentUrl: null },
        data: {
          // The panel's copy: the final report HR sent to EXCO.
          excoDocumentUrl: doc.reportUrl, excoDocumentName: doc.reportName, excoDocumentHash: doc.reportHash,
          excoReference: input.excoReference, excoApprovedOn: input.decidedOn, excoUploadedAt: now, excoUploadedById: req.user.id
        }
      });
      if (moved.count === 0) return false;
      if (struck.length) {
        const rejected = await tx.application.updateMany({
          where: { id: { in: struck.map((s) => s.applicationId) }, status: 'Interviewed' },
          data: {
            status: 'Rejected', rejectedAt: now, rejectedById: req.user.id, rejectionReason: excoDecisions.CANDIDATE_REASON,
            statusBeforeRejection: 'Interviewed', regretHeldAt: now, rank: null, listStatus: null, ...CLEARED_MERIT, rankVersion: { increment: 1 }
          }
        });
        if (rejected.count !== struck.length) throw Object.assign(new Error('changed'), { code: 'CHANGED' });
      }
      if (failed.length) {
        const rejected = await tx.application.updateMany({
          where: { id: { in: failed.map((f) => f.applicationId) }, status: 'Interviewed' },
          data: {
            status: 'Rejected', rejectedAt: now, rejectedById: req.user.id, rejectionReason: excoDecisions.CANDIDATE_REASON,
            statusBeforeRejection: 'Interviewed', regretHeldAt: now, rank: null, listStatus: null, ...CLEARED_MERIT, rankVersion: { increment: 1 }
          }
        });
        if (rejected.count !== failed.length) throw Object.assign(new Error('changed'), { code: 'CHANGED' });
      }
      // EXCO's decision is the approved merit list (15 Dec 2026).
      merit = await setFromExco(tx, order, vacancy.positionsRequired || 1, req.user.id, now);
      await excoDecisions.record(tx, { ...base, changes });
      return true;
    }).catch((err) => {
      if (err.code === 'CHANGED') return false;
      throw err;
    });
    if (!ok) { discard(req.file); return res.status(409).json({ error: 'The interview results changed meanwhile - reload and try again' }); }

    await auditService.record({
      entityType: 'Vacancy', entityId: panel.vacancyId, actor,
      action: input.decision === 'Approved' ? 'EXCO approved the interview report' : 'EXCO approved the interview report with changes',
      after: { excoReference: input.excoReference, reportName: doc.reportName, minuteName: doc.documentName || null, struckOff: struck.length, reordered: reordered.length },
      fields: ['excoReference', 'reportName', 'minuteName', 'struckOff', 'reordered'],
      comment: [input.comments, input.reorderReason && `Order changed: ${input.reorderReason}`].filter(Boolean).join(' ') || null,
      details: reordered.length ? { reordered } : undefined
    });
    if (order.length) {
      await auditService.record({
        entityType: 'Vacancy', entityId: panel.vacancyId, actor, action: 'Merit list set by EXCO’s decision on the interview report',
        details: { applicationIds: order, primaryCount: merit.primaryCount, reserveCount: merit.reserveCount }
      });
      await auditService.recordMany(order.map((id, i) => ({
        entityType: 'Application', entityId: id, actor, action: 'On the merit list approved by EXCO',
        after: { meritRank: i + 1, meritListStatus: i < (vacancy.positionsRequired || 1) ? 'Primary' : 'Reserve' }, fields: ['meritRank', 'meritListStatus']
      })));
      await hiringManagers.notify(vacancy, 'meritListApproved', {
        primary: order.slice(0, merit.primaryCount).map(name),
        reserve: order.slice(merit.primaryCount).map(name)
      });
    }
    await auditService.recordMany(struck.map((s) => ({
      entityType: 'Application', entityId: s.applicationId, action: 'Application rejected (not approved for appointment by EXCO)', actor,
      before: { status: 'Interviewed' }, after: { status: 'Rejected' }, fields: ['status'], comment: input.comments || null
    })));
    await auditService.recordMany(failed.map((f) => ({
      entityType: 'Application', entityId: f.applicationId, action: 'Application rejected (below the interview pass mark, EXCO approved the report)', actor,
      before: { status: 'Interviewed' }, after: { status: 'Rejected' }, fields: ['status']
    })));
    // Told once the job is closed (heldRegretService), not now (UAT, 14 Dec 2026).
    await excoDecisions.announce(vacancy, 'Interview', input.decision, [
      struck.length && `${struck.length} candidate(s) struck off.`,
      failed.length && `${failed.length} candidate(s) below the pass mark are not going forward - they will be told once the vacancy is filled or closed.`,
      reordered.length && 'The order of appointment was changed - the merit list follows EXCO’s order.',
      order.length && `The merit list is approved: ${merit.primaryCount} recommended for appointment, ${merit.reserveCount} on reserve. Offers can now be drafted.`
    ].filter(Boolean).join(' ') || null);
    broadcastDashboardEvent('InterviewPanelUpdated', { vacancyId: panel.vacancyId });
    res.status(201);
    return get(req, res);
  } catch (err) {
    discard(req.file);
    throw err;
  }
}

module.exports = {
  get, create, update, addPanelist, updatePanelist, removePanelist, reissueLink,
  submitNomination, approveNomination, returnNomination, pendingNominations,
  openScoring, recordAssessment, enterAssessmentMark, missingMarks, close, closePanel, decideExco, computeResults, scorersOf, linkFor, emailPanelist,
  enterPanelistMarks, recordPanelistMarks, confirmationsOf, readMarks, entriesOf, stateOf,
  lockSheet, setSheetLock, sheetChanges, sheetEditor, setupAccess, openScoringFor
};
