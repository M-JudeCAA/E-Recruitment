const prisma = require('../config/db');
const { formatDeadline } = require('../utils/interviewFormat');

// Where a vacancy is in the process, worked out from its records - never
// stored, so it can't drift from them. Drives the staff workspace: the Stage
// and "Waiting on" columns of the vacancy list, the step bar and "Next step"
// box on a vacancy's page, and the Inbox (inboxService), which lists the
// next steps that are the viewer's to take.
//
// next: { kind, text, short, who, role, tab, excludeStaffIds, since }
//   role - the tier responsible (null when nobody on staff acts: the
//          candidate, the committee, the panel), used by the Inbox
//   tab  - the vacancy page tab where the step is taken
//   excludeStaffIds - who may not take it (self-approval rules)

const STEPS = [
  { key: 'approval', label: 'Approval', tab: 'overview' },
  { key: 'advertised', label: 'Advertised', tab: 'applicants' },
  { key: 'committee', label: 'Committee', tab: 'committee' },
  { key: 'exco', label: 'EXCO', tab: 'interviews' },
  { key: 'interviews', label: 'Interviews', tab: 'interviews' },
  { key: 'merit', label: 'Merit list', tab: 'merit' },
  { key: 'offers', label: 'Offers', tab: 'merit' },
  { key: 'hired', label: 'Hired', tab: 'merit' }
];
const STEP_INDEX = Object.fromEntries(STEPS.map((s, i) => [s.key, i]));

const WHO = {
  HR_Officer: 'HR Officer',
  Senior_HR_Officer: 'Senior HR Officer',
  Principal_HR_Officer: 'Principal HR Officer',
  Manager: 'Manager or Director',
  Director: 'Director HR & Admin'
};

function formatDay(date) {
  try {
    return new Date(date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: process.env.APP_TIMEZONE || 'Africa/Kampala' });
  } catch {
    return new Date(date).toDateString();
  }
}

const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const names = (apps) => {
  const list = apps.map((a) => a.candidate?.fullName || 'A candidate');
  return list.length <= 2 ? list.join(' and ') : `${list.slice(0, 2).join(', ')} and ${plural(list.length - 2, 'other')}`;
};

// Any HR officer up to a Principal HR Officer attaches EXCO's signed copy.
// `dhra` on a step (Shortlisting / Interview / Stage) says the report is with
// the DHRA to present to EXCO meanwhile - the Inbox lists it for Directors
// (and Managers, to see) as well (inboxService).
const EXCO_STEP = { upTo: 'Principal_HR_Officer', who: 'HR Officer' };

function step(kind, role, text, short, tab, extra = {}) {
  return { kind, role, who: role ? WHO[role] : extra.who, text, short, tab, excludeStaffIds: [], ...extra };
}

// After EXCO's decision on the shortlist (15 Dec 2026): the interview panel
// is set up and approved by the DHRA, then the interviews are booked. A
// vacancy that booked interviews before this, with no panel, books as before.
function panelOrSchedule(panel, shortlisted, legacyBooking, lead) {
  const toBook = `${plural(shortlisted.length, 'shortlisted candidate')} to book once it is approved.`;
  if (!panel && !legacyBooking) {
    return step('panelSetup', 'Senior_HR_Officer', `${lead}Set up the interview panel and submit it to the DHRA. ${toBook}`, 'interview panel', 'interviews');
  }
  if (panel && panel.nominationStatus === 'Submitted') {
    return step('approvePanel', null, `The interview panel is waiting for the DHRA’s approval. ${toBook}`, 'panel approval', 'interviews', { who: 'Director HR & Admin' });
  }
  if (panel && panel.nominationStatus === 'Returned') {
    return step('revisePanel', 'Senior_HR_Officer', 'The DHRA returned the interview panel. Change the panelists and submit it again.', 'revise panel', 'interviews');
  }
  if (panel && panel.nominationStatus !== 'Approved') {
    return step('panelSetup', 'Senior_HR_Officer', `${lead}Finish the interview panel and submit it to the DHRA. ${toBook}`, 'interview panel', 'interviews');
  }
  return step('scheduleInterviews', 'Senior_HR_Officer',
    `${lead}Book ${plural(shortlisted.length, 'interview')}.`, 'schedule interviews', 'interviews');
}

/** Pure: the progress of one vacancy from its facts. Exported for tests. */
// Cut-off stages (15 Dec 2026): between EXCO's approval of the interview
// shortlist and the interviews, the first stage not yet decided by EXCO is
// the next step.
function stageStep(stages) {
  const s = (stages || []).find((x) => x.status !== 'Decided');
  if (!s) return null;
  const extra = { stageId: s.id };
  if (s.status === 'Setup') {
    const lead = s.recordedBy === 'Panel' && !s.assessorCount ? `Add the assessors for the ${s.name}, then invite` : 'Invite';
    return step('stageInvite', 'Senior_HR_Officer', `${lead} the candidates to the ${s.name} - its date and venue.`, s.name, 'interviews', extra);
  }
  if (s.status === 'Recording') {
    return s.recordedBy === 'Panel'
      ? step('stageResults', 'Senior_HR_Officer', `The assessors are recording the ${s.name} results. Close the stage once they are all in.`, `${s.name} results`, 'interviews', extra)
      : step('stageResults', 'HR_Officer', `Record the ${s.name} results from the signed result sheet, then close the stage.`, `${s.name} results`, 'interviews', extra);
  }
  return step('stageExco', 'HR_Officer', `The ${s.name} has closed. Open its report for EXCO and record EXCO’s decision with the final report and EXCO’s minute - only those EXCO approves go on.`,
    `EXCO decision on the ${s.name}`, 'interviews', { ...extra, ...EXCO_STEP, dhra: 'Stage', stageName: s.name });
}

function computeProgress(vacancy, facts = {}, now = new Date()) {
  const apps = facts.applications || [];
  const stages = facts.stages || [];
  const pendingStage = stages.find((x) => x.status !== 'Decided') || null;
  const exercise = facts.exercise || null;
  // The vacancy's interview panel, when interviews are scored in the system.
  const panel = facts.panel || null;
  // While a panel is open its interviews get their results when it closes.
  const resultsDue = panel && panel.status !== 'Closed' ? 0 : facts.resultsDue || 0;
  const posts = vacancy.positionsRequired || 1;
  const count = (...statuses) => apps.filter((a) => statuses.includes(a.status)).length;
  const offers = apps.filter((a) => a.offer).map((a) => ({ ...a.offer, app: a }));
  const accepted = offers.filter((o) => o.status === 'Accepted').length;
  const hired = apps.filter((a) => a.hire).length;
  const deadlinePassed = vacancy.deadline && new Date(vacancy.deadline) < now;

  let stepIndex = null;
  let stage;
  let next = null;

  if (vacancy.status === 'Rejected') {
    stage = { label: 'Rejected', tone: 'bad' };
  } else if (vacancy.status === 'Closed') {
    stage = { label: 'Closed', tone: 'neutral' };
  } else if (vacancy.status === 'Returned') {
    stepIndex = 0;
    stage = { label: 'Returned for changes', tone: 'warn' };
    next = step('resubmitVacancy', 'HR_Officer',
      `Returned by the approver${vacancy.returnReason ? `: “${vacancy.returnReason}”` : ''}. Edit it and resubmit it for approval.`,
      'resubmit', 'overview');
  } else if (vacancy.status === 'PendingApproval') {
    stepIndex = 0;
    stage = { label: 'Pending approval', tone: 'warn' };
    next = step('approveVacancy', 'Principal_HR_Officer',
      'A Principal HR Officer, Manager or Director approves it before it is advertised.', 'approval', 'overview',
      { upTo: 'Director', who: 'Principal HR Officer, Manager or Director', excludeStaffIds: [vacancy.createdById].filter(Boolean), since: vacancy.approvalRequestedAt || vacancy.createdAt });
  } else if (vacancy.status === 'Filled') {
    stepIndex = 7;
    stage = { label: 'Filled', tone: 'ok' };
    const toHire = apps.filter((a) => a.offer?.status === 'Accepted' && !a.hire);
    if (toHire.length) {
      next = step('markHired', 'Principal_HR_Officer',
        `${names(toHire)} accepted. Mark ${toHire.length === 1 ? 'them' : 'them'} as hired with the signed appointing instrument.`,
        'mark as hired', 'merit');
    }
  } else if (!deadlinePassed) {
    stepIndex = 1;
    stage = { label: 'Advertised', tone: 'ok' };
    if (exercise?.nominationStatus === 'Submitted') {
      next = step('approveCommittee', 'Director',
        'The shortlisting committee is waiting for the DHRA’s approval.', 'committee approval', 'committee',
        { excludeStaffIds: [exercise.nominationSubmittedById].filter(Boolean), since: exercise.nominationSubmittedAt });
    } else if (exercise?.nominationStatus === 'Returned') {
      next = step('reviseCommittee', 'Senior_HR_Officer',
        'The DHRA returned the shortlisting committee. Change the members and submit it again.', 'revise committee', 'committee');
    } else {
      next = step('advertising', null,
        `Applications close on ${vacancy.deadline ? formatDeadline(vacancy.deadline) : 'the closing date'}. ${plural(apps.length, 'application')} so far.`,
        vacancy.deadline ? `closes ${formatDay(vacancy.deadline)}` : 'advertised', 'applicants', { who: 'Applicants' });
    }
  } else {
    // Closed to applications: the furthest step any application has reached.
    const recommended = offers.filter((o) => o.status === 'Recommended');
    const returned = offers.filter((o) => o.status === 'Returned');
    // Offers made outside the system (31 Dec 2026) wait for HR to record the
    // answer; the rest for the candidate to give it here.
    const answerToRecord = offers.filter((o) => o.status === 'Approved' && o.recordedOutside);
    const withCandidate = offers.filter((o) => ['Approved', 'Extended'].includes(o.status) && !o.recordedOutside);
    const primaryNoOffer = apps.filter((a) => a.meritStatus === 'Approved' && a.meritListStatus === 'Primary' && !a.offer && a.status === 'Interviewed');
    const meritApproved = apps.some((a) => a.meritStatus === 'Approved');
    const meritProposed = apps.filter((a) => a.meritStatus === 'Proposed');
    const scheduled = count('InterviewScheduled');
    const interviewed = count('Interviewed', 'Offered');
    const shortlisted = apps.filter((a) => a.status === 'Shortlisted');
    const awaitingExco = shortlisted.filter((a) => !a.excoApprovalId && !a.hasRounds);
    const proposed = apps.filter((a) => a.status === 'ShortlistProposed');
    const legacyBooking = apps.some((a) => a.hasRounds);
    // The committee's passes not yet sent to the DHRA (shortlistCommitteeController.sendToDhra).
    const passedToSend = apps.filter((a) => a.status === 'UnderReview' && a.committeeBand === 'Passed');

    if (offers.length || primaryNoOffer.length || meritApproved) {
      stepIndex = 6;
      stage = { label: `Offers · ${accepted} of ${posts} accepted`, tone: 'brand' };
      const toCheck = recommended.filter((o) => !o.checkedAt);
      const toApprove = recommended.filter((o) => o.checkedAt);
      if (toCheck.length) {
        next = step('checkOffer', 'Manager',
          `${names(toCheck.map((o) => o.app))}’s offer${toCheck.length > 1 ? 's are' : ' is'} waiting for a Manager to check and forward for approval.`, 'check offer', 'merit',
          { upTo: 'Manager', who: 'Manager', excludeStaffIds: toCheck.map((o) => o.recommendedById).filter(Boolean), since: toCheck[0].recommendedDate });
      } else if (toApprove.length) {
        next = step('approveOffer', 'Director',
          `${names(toApprove.map((o) => o.app))}’s offer${toApprove.length > 1 ? 's are' : ' is'} checked and waiting for a Director's approval.`, 'offer approval', 'merit',
          { who: 'Director', excludeStaffIds: toApprove.flatMap((o) => [o.recommendedById, o.checkedById]).filter(Boolean), since: toApprove[0].checkedAt });
      } else if (returned.length) {
        next = step('reviseOffer', 'Principal_HR_Officer',
          `${names(returned.map((o) => o.app))}’s offer was returned by the approver. Revise it.`, 'revise offer', 'merit');
      } else if (primaryNoOffer.length) {
        next = step('draftOffer', 'Principal_HR_Officer',
          `${names(primaryNoOffer)} ${primaryNoOffer.length === 1 ? 'is' : 'are'} Primary on the merit list with no offer yet. Make the offer outside the system and record it here.`, 'record offer', 'merit');
      } else if (apps.some((a) => a.offer?.status === 'Accepted' && !a.hire)) {
        const toHire = apps.filter((a) => a.offer?.status === 'Accepted' && !a.hire);
        next = step('markHired', 'Principal_HR_Officer',
          `${names(toHire)} accepted. Mark them as hired with the signed appointing instrument.`, 'mark as hired', 'merit');
      } else if (answerToRecord.length) {
        next = step('recordAnswer', 'Principal_HR_Officer',
          `${names(answerToRecord.map((o) => o.app))} ${answerToRecord.length === 1 ? 'has' : 'have'} the offer. Record the answer once you have it.`,
          'candidate’s answer', 'merit');
      } else if (withCandidate.length) {
        const first = withCandidate[0];
        next = step('withCandidate', null,
          `${names(withCandidate.map((o) => o.app))} ${withCandidate.length === 1 ? 'has' : 'have'} the offer${first.responseDeadline ? ` and must answer by ${formatDay(first.responseDeadline)}` : ''}.`,
          'candidate’s answer', 'merit', { who: 'Candidate' });
      }
    } else if (meritProposed.length) {
      stepIndex = 5;
      stage = { label: 'Merit list for approval', tone: 'warn' };
      next = step('approveMerit', 'Principal_HR_Officer',
        'The merit list has been proposed. Approve it, or change it and propose again.', 'approve merit list', 'merit',
        { excludeStaffIds: [...new Set(meritProposed.map((a) => a.meritProposedById).filter(Boolean))], since: meritProposed[0].meritProposedAt });
    } else if (interviewed || scheduled || resultsDue) {
      stepIndex = 4;
      stage = { label: 'Interviews', tone: 'info' };
      if (panel?.status === 'Scoring' && scheduled) {
        next = step('closePanel', 'Senior_HR_Officer',
          `The interview panel is scoring ${plural(scheduled, 'candidate')}. The secretary enters the panelists' marks from the signed sheets and the assessment marks; close the panel once every panelist has confirmed theirs.`, 'interview panel', 'interviews');
      } else if (resultsDue) {
        next = step('recordResults', 'HR_Officer',
          `${plural(resultsDue, 'interview')} held with no results recorded. Record them from the panel’s signed score sheet.`, 'record results', 'interviews');
      } else if (awaitingExco.length) {
        next = step('attachExco', 'HR_Officer',
          `${plural(awaitingExco.length, 'candidate')} on the interview shortlist still need EXCO’s approval. Print the shortlist for EXCO and record EXCO’s decision with the final report and EXCO’s minute.`,
          'EXCO approval', 'interviews', { ...EXCO_STEP, dhra: 'Shortlisting' });
      } else if (shortlisted.length) {
        next = stageStep(stages) || panelOrSchedule(panel, shortlisted, legacyBooking, '');
      } else if (scheduled) {
        next = step('interviewsBooked', null, `${plural(scheduled, 'interview')} booked.`, 'interviews', 'interviews', { who: 'Interview panel' });
      } else if (panel && panel.status === 'Closed' && !panel.excoDocumentUrl) {
        next = step('attachExcoReport', 'HR_Officer',
          'The interview panel has closed. Open the interview report, with its proposed merit list, for EXCO and record EXCO’s decision with the final report and EXCO’s minute - that decision is the approved merit list.', 'EXCO decision on the report', 'interviews', { dhra: 'Interview' });
      } else if (panel && panel.excoDocumentUrl) {
        next = step('noAppointable', 'HR_Officer',
          'EXCO’s decision on the interview report leaves nobody to appoint. Close the vacancy, and readvertise it if the post is still needed.', 'close or readvertise', 'overview');
      } else {
        next = step('proposeMerit', 'Senior_HR_Officer',
          'Every interview has a verdict. Rank the candidates on the merit list and propose it.', 'propose merit list', 'merit');
      }
    } else if (awaitingExco.length) {
      stepIndex = 3;
      stage = { label: 'With the DHRA for EXCO', tone: 'warn' };
      next = step('attachExco', 'HR_Officer',
        `The shortlisting report is with the DHRA to present to EXCO (${plural(awaitingExco.length, 'candidate')} proposed for interview). Record EXCO’s decision with the signed minute.`, 'EXCO decision', 'interviews', { ...EXCO_STEP, dhra: 'Shortlisting' });
    } else if (shortlisted.length) {
      stepIndex = 4;
      stage = pendingStage ? { label: `Cut-off stages · ${pendingStage.name}`, tone: 'info' } : { label: 'Interviews', tone: 'info' };
      next = stageStep(stages) || panelOrSchedule(panel, shortlisted, legacyBooking, stages.length ? 'Every cut-off stage has EXCO’s decision. ' : 'EXCO approved the interview shortlist. ');
    } else if (proposed.length) {
      stepIndex = 2;
      stage = { label: 'Shortlist for approval', tone: 'warn' };
      next = step('approveShortlist', 'Principal_HR_Officer',
        `${plural(proposed.length, 'candidate')} proposed for interview. Approve the interview shortlist.`, 'approve shortlist', 'committee',
        { excludeStaffIds: [...new Set(proposed.map((a) => a.shortlistProposedById).filter(Boolean))] });
    } else if (exercise) {
      stepIndex = 2;
      if (exercise.status === 'Setup') {
        const n = exercise.nominationStatus;
        stage = { label: n === 'Submitted' ? 'Committee awaiting DHRA' : 'Committee setup', tone: n === 'Submitted' || n === 'Returned' ? 'warn' : 'info' };
        if (n === 'Submitted') {
          next = step('approveCommittee', 'Director', 'The shortlisting committee is waiting for the DHRA’s approval.', 'committee approval', 'committee',
            { excludeStaffIds: [exercise.nominationSubmittedById].filter(Boolean), since: exercise.nominationSubmittedAt });
        } else if (n === 'Returned') {
          next = step('reviseCommittee', 'Senior_HR_Officer', 'The DHRA returned the committee. Change the members and submit it again.', 'revise committee', 'committee');
        } else if (n === 'Approved' && !exercise.sheetLockedAt) {
          // Since 14 Dec 2026 the secretary (the chair when there is none)
          // prepares the sheet on their link; HR can still do it.
          next = step('committeeSheet', 'Senior_HR_Officer',
            'The DHRA approved the committee. The secretary (the chair, if there is no secretary) prepares and locks the assessment sheet on their link - HR can do it here instead. Then the chair opens rating.',
            'assessment sheet', 'committee', { who: 'Committee secretary' });
        } else if (n === 'Approved') {
          next = step('openRating', 'Senior_HR_Officer',
            'The assessment sheet is locked. The chair opens rating on their link so the members can start - HR can open it here instead.',
            'open rating', 'committee', { who: 'Committee chair' });
        } else {
          next = step('committeeSetup', 'Senior_HR_Officer',
            'Name the committee - at least three members who rate, a chair and, if wanted, a secretary - and submit it to the DHRA for approval. Once it is approved, the secretary prepares and locks the assessment sheet and the chair opens rating.',
            'committee setup', 'committee');
        }
      } else if (exercise.status === 'Rating') {
        stage = { label: 'Committee · rating', tone: 'info' };
        next = step('committeeRating', null, 'The committee members are rating the applicants.', 'ratings', 'committee', { who: 'Committee' });
      } else if (exercise.status === 'Moderation') {
        stage = { label: 'Committee · moderation', tone: 'info' };
        next = step('committeeModeration', null, 'The chair is ruling on the disputed criteria before the exercise can close.', 'moderation', 'committee', { who: 'Committee chair' });
      } else {
        stage = { label: 'Committee closed', tone: 'info' };
        next = passedToSend.length
          ? step('sendShortlist', 'Principal_HR_Officer',
            `The committee has closed: ${plural(passedToSend.length, 'applicant')} passed. Review the result and send the shortlist to the DHRA to present to EXCO.`,
            'send to the DHRA', 'committee', { who: 'Principal HR Officer or Manager', since: exercise.closedAt })
          : step('noneToShortlist', 'HR_Officer',
            'The committee has closed and nobody it passed is still in the pool. Close the vacancy, and readvertise it if the post is still needed.', 'close or readvertise', 'overview');
      }
    } else if (!apps.length) {
      stepIndex = 1;
      stage = { label: 'No applicants', tone: 'warn' };
      next = step('noApplicants', 'HR_Officer', 'Nobody applied. Readvertise it or close it.', 'readvertise or close', 'overview');
    } else if (count('Submitted') && !vacancy.reviewStartedAt) {
      stepIndex = 2;
      stage = { label: 'Ready for review', tone: 'info' };
      next = step('beginReview', 'Senior_HR_Officer',
        `Applications closed with ${plural(apps.length, 'applicant')}. Begin review to screen them, then set up the shortlisting committee.`, 'begin review', 'committee');
    } else {
      stepIndex = 2;
      stage = { label: 'Shortlisting', tone: 'info' };
      next = step('committeeSetup', 'Senior_HR_Officer', 'Set up the shortlisting committee for these applicants.', 'committee setup', 'committee');
    }
  }

  let steps = STEPS.map((s, i) => {
    let state = 'todo';
    if (stepIndex != null) state = i < stepIndex ? 'done' : i === stepIndex ? 'now' : 'todo';
    if (vacancy.status === 'Filled' && i < 7) state = 'done';
    if (vacancy.status === 'Filled' && i === 7) state = hired >= posts ? 'done' : 'now';
    const detail = s.key === 'advertised' && stepIndex != null && stepIndex >= 1 ? String(apps.length)
      : s.key === 'offers' ? `${accepted}/${posts}`
        : s.key === 'hired' ? `${hired}/${posts}` : null;
    return { ...s, state, detail };
  });
  // The cut-off stages, between EXCO and the interviews, when the vacancy has any.
  if (stages.length) {
    const decided = stages.filter((x) => x.status === 'Decided').length;
    const interviews = steps.find((s) => s.key === 'interviews');
    let state = interviews.state === 'todo' ? 'todo' : 'done';
    if (pendingStage && interviews.state === 'now') {
      state = 'now';
      interviews.state = 'todo';
    }
    if (vacancy.status === 'Filled') state = 'done';
    const at = steps.indexOf(interviews);
    steps = [...steps.slice(0, at), { key: 'stages', label: 'Cut-off stages', tab: 'interviews', state, detail: `${decided}/${stages.length}` }, ...steps.slice(at)];
  }

  return {
    stage,
    stepIndex,
    steps,
    next,
    waitingOn: next ? `${next.who}${next.short ? ` · ${next.short}` : ''}` : null,
    counts: { applicants: apps.length, accepted, hired, posts }
  };
}

/** The facts computeProgress needs, for many vacancies at once (three queries). */
async function loadFacts(vacancyIds, now = new Date()) {
  const byVacancy = new Map(vacancyIds.map((id) => [id, { applications: [], exercise: null, panel: null, resultsDue: 0, stages: [] }]));
  if (!vacancyIds.length) return byVacancy;
  const [applications, exercises, dueRounds, panels, stages] = await Promise.all([
    prisma.application.findMany({
      where: { vacancyId: { in: vacancyIds }, status: { not: 'Draft' } },
      select: {
        id: true, vacancyId: true, status: true, excoApprovalId: true, shortlistProposedById: true, committeeBand: true,
        meritStatus: true, meritListStatus: true, meritProposedById: true, meritProposedAt: true,
        candidate: { select: { fullName: true } },
        offer: { select: { id: true, status: true, recommendedById: true, recommendedDate: true, checkedById: true, checkedAt: true, responseDeadline: true, recordedOutside: true } },
        hire: { select: { id: true } },
        _count: { select: { interviewRounds: true } }
      }
    }),
    prisma.shortlistExercise.findMany({
      where: { vacancyId: { in: vacancyIds } },
      select: { vacancyId: true, status: true, closedAt: true, nominationStatus: true, nominationSubmittedById: true, nominationSubmittedAt: true, sheetLockedAt: true }
    }),
    prisma.interviewRound.findMany({
      // Rounds the interview panel scores aren't recorded by HR.
      where: { status: 'Scheduled', scheduledDate: { lt: now }, panelId: null, application: { vacancyId: { in: vacancyIds } } },
      select: { application: { select: { vacancyId: true } } }
    }),
    prisma.interviewPanel.findMany({
      where: { vacancyId: { in: vacancyIds } },
      select: { vacancyId: true, status: true, excoDocumentUrl: true, nominationStatus: true }
    }),
    prisma.selectionStage.findMany({
      where: { vacancyId: { in: vacancyIds } },
      orderBy: { position: 'asc' },
      select: { id: true, vacancyId: true, name: true, position: true, status: true, recordedBy: true, _count: { select: { assessors: { where: { replacedAt: null } } } } }
    })
  ]);
  for (const s of stages || []) {
    byVacancy.get(s.vacancyId)?.stages.push({ ...s, assessorCount: s._count?.assessors || 0 });
  }
  for (const p of panels || []) {
    const f = byVacancy.get(p.vacancyId);
    if (f) f.panel = p;
  }
  for (const a of applications || []) {
    byVacancy.get(a.vacancyId)?.applications.push({ ...a, hasRounds: (a._count?.interviewRounds || 0) > 0 });
  }
  for (const e of exercises || []) {
    const f = byVacancy.get(e.vacancyId);
    if (f) f.exercise = e;
  }
  for (const r of dueRounds || []) {
    const f = byVacancy.get(r.application?.vacancyId);
    if (f) f.resultsDue += 1;
  }
  return byVacancy;
}

/** Map of vacancy id -> progress, for vacancy rows already loaded. */
async function progressFor(vacancies, now = new Date()) {
  const facts = await loadFacts(vacancies.map((v) => v.id), now);
  return new Map(vacancies.map((v) => [v.id, computeProgress(v, facts.get(v.id), now)]));
}

module.exports = { STEPS, STEP_INDEX, WHO, computeProgress, loadFacts, progressFor };
