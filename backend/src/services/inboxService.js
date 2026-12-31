const prisma = require('../config/db');
const { ROLE_RANK } = require('../middleware/auth');
const delegationModel = require('../models/delegationModel');
const conflictOfInterest = require('./conflictOfInterestService');
const vacancyProgress = require('./vacancyProgressService');
const internalVerification = require('./internalVerificationService');
const { computeStatus } = require('./slaStatusService');
const { POSITION_LEVELS } = require('../utils/positionLevels');
const { employmentCheckRequired } = require('../utils/employmentCheck');

// The staff Inbox (GET /api/dashboard/inbox): everything waiting for the
// person looking, in one list, oldest due first - the landing page for every
// staff role. Built from the same facts as each vacancy's "Next step"
// (vacancyProgressService), plus the approvals that are not one per vacancy
// (each offer, each department, data requests) and candidates' requests for
// another interview time.
//
// Who sees a step: the tier responsible for it and the tier directly above
// (a Senior HR Officer's step also shows to the Principal HR Officer), using
// the viewer's own rank or an active delegation's, whichever is higher. The
// self-approval rules apply: nobody is asked to approve what they proposed.
// Vacancies the viewer (or their delegator) applied for are left out.

const DAY = 24 * 60 * 60 * 1000;
const LEVEL_NAMES = Object.fromEntries(POSITION_LEVELS.map((l) => [l.value, l.label]));

const KIND_LABELS = {
  approveVacancy: 'Vacancy approval',
  stageInvite: 'Cut-off stage to invite',
  stageResults: 'Cut-off stage results',
  stageExco: 'EXCO decision on a cut-off stage',
  resubmitVacancy: 'Returned vacancy',
  approveCommittee: 'Committee approval',
  reviseCommittee: 'Returned committee',
  committeeSetup: 'Committee setup',
  committeeSheet: 'Committee assessment sheet',
  openRating: 'Open rating',
  proposeShortlist: 'Propose shortlist',
  sendShortlist: 'Send shortlist to the DHRA',
  noneToShortlist: 'Nobody passed',
  panelSetup: 'Interview panel setup',
  revisePanel: 'Returned interview panel',
  noAppointable: 'Nobody to appoint',
  approveShortlist: 'Shortlist approval',
  beginReview: 'Begin review',
  attachExco: 'EXCO approval',
  scheduleInterviews: 'Schedule interviews',
  recordResults: 'Record results',
  closePanel: 'Interview panel',
  attachExcoReport: 'EXCO decision on the interview report',
  proposeMerit: 'Propose merit list',
  approveMerit: 'Merit list approval',
  draftOffer: 'Record offer',
  recordAnswer: 'Answer to an offer',
  reviseOffer: 'Returned offer',
  markHired: 'Mark as hired',
  noApplicants: 'No applicants'
};

const REVIEW_KINDS = { approveVacancy: 'vacancy', approveCommittee: 'committee', sendShortlist: 'sendShortlist' };

// A report with the DHRA to present to EXCO (a step's `dhra`,
// vacancyProgressService): HR records EXCO's decision, the DHRA presents the
// report. Directors get an item to open it; Managers see it, view-only.
const PRESENTING = {
  Shortlisting: {
    what: () => 'shortlisting report',
    key: (v) => `vacancy-${v.id}-presentShortlist`,
    notice: (v) => ({ taskType: 'ShortlistSentToDhra', taskId: v.id, vacancyId: v.id })
  },
  Interview: {
    what: () => 'interview report',
    key: (v) => `vacancy-${v.id}-presentInterviewReport`,
    notice: (v) => ({ taskType: 'InterviewReportReady', taskId: v.id, vacancyId: v.id })
  },
  Stage: {
    what: (next) => `${next.stageName || 'cut-off stage'} report`,
    key: (v, next) => `stage-${next.stageId}-presentReport`,
    notice: (v, next) => ({ taskType: 'StageReportReady', taskId: next.stageId, vacancyId: v.id })
  }
};

// A view-only item: the Manager sees what is with the DHRA, never acts on it
// (the approval routes refuse them) - not counted as waiting for them
// (`info`), nor reminded about (no `notice`).
const viewOnly = (item) => ({ ...item, info: true, viewOnly: true, group: 'later', notice: null, review: item.review ? { ...item.review, viewOnly: true } : null });

// The approval steps, and the notice that tells an approver about each
// (approvalNotificationService; the reminders in
// scripts/sendApprovalReminders.js). A committee's notice is about the
// committee exercise, looked up from the vacancy.
const APPROVAL_NOTICES = {
  approveVacancy: 'VacancyApproval',
  approveShortlist: 'ShortlistProposed',
  sendShortlist: 'ShortlistReadyToSend',
  approveMerit: 'MeritListProposed',
  approveCommittee: 'CommitteeNominationSubmitted'
};

// Review steps - someone looks something over and passes it on, nobody
// approves it: the committee's result sent to the DHRA (sendShortlist), a
// report the DHRA presents to EXCO, a Manager checking an offer before the
// Directors approve it. Their people are told once (the notice, or the
// catch-up if it never went out) and are neither in the daily reminder
// (`remind: false`, scripts/sendApprovalReminders.js) nor escalated
// (scripts/checkSlaEscalations.js). Only approvers are reminded.
// recordAnswer: waiting on the candidate outside the system - told once, never nagged.
const REVIEW_STEPS = new Set(['sendShortlist', 'recordAnswer']);

function inAudience(role, rank, upTo) {
  if (!role) return false;
  const base = ROLE_RANK[role];
  // "Manager" steps are Manager-or-Director steps already; upTo (vacancy
  // approval: Principal HR Officer to Director) widens a step further.
  const top = upTo ? ROLE_RANK[upTo] : role === 'Manager' ? ROLE_RANK.Director : base + 1;
  return rank >= base && rank <= top;
}

function waitingLabel(since, now) {
  if (!since) return null;
  const days = Math.floor((now - new Date(since)) / DAY);
  return days <= 0 ? 'waiting since today' : days === 1 ? 'waiting 1 day' : `waiting ${days} days`;
}

function dueLabel(dueAt, now) {
  const hours = (new Date(dueAt) - now) / (60 * 60 * 1000);
  if (hours <= 0) {
    const over = Math.ceil(-hours / 24);
    return over <= 1 ? '1 day over' : `${over} days over`;
  }
  if (hours < 24) return 'due today';
  const days = Math.ceil(hours / 24);
  return days === 1 ? 'due tomorrow' : `due in ${days} days`;
}

function group(item, now) {
  if (item.overdue) return 'overdue';
  if (item.dueAt && new Date(item.dueAt) - now > 7 * DAY) return 'later';
  return item.group || 'week';
}

async function sla(taskType, id, since, now) {
  try {
    const status = await computeStatus(taskType, { id, since });
    if (!status) return {};
    return { dueAt: status.dueAt, overdue: status.isOverdue, due: dueLabel(status.dueAt, now) };
  } catch {
    return {};
  }
}

async function forStaff(req, now = new Date()) {
  const me = req.user.id;
  const ownRank = ROLE_RANK[req.user.role] || 0;
  const [actingFor, delegatedTo] = await Promise.all([
    delegationModel.findActiveForDelegate(me, now),
    prisma.delegation.findFirst({
      where: { delegatorId: me, startDate: { lte: now }, endDate: { gte: now } },
      select: { endDate: true, delegate: { select: { name: true } } }
    })
  ]);
  const delegatedRank = actingFor ? ROLE_RANK[actingFor.delegator?.role] || 0 : 0;
  const rank = Math.max(ownRank, delegatedRank);
  // Acting under a delegation, the delegator's conflicts apply too.
  if (delegatedRank > ownRank) req.actingAsDelegateFor = actingFor.delegatorId;
  // A step this role takes is the viewer's only by the delegation.
  const borrowed = (role) => Boolean(req.actingAsDelegateFor) && (ROLE_RANK[role] || 0) > ownRank;
  const conflicted = await conflictOfInterest.conflictedVacancyIds(req);
  const notConflicted = conflicted.length ? { notIn: conflicted } : undefined;

  const vacancies = await prisma.vacancy.findMany({
    where: { status: { in: ['PendingApproval', 'Returned', 'Open', 'PartiallyFilled', 'Filled'] }, ...(notConflicted ? { id: notConflicted } : {}) },
    select: {
      id: true, jobRef: true, title: true, status: true, deadline: true, positionsRequired: true, createdById: true,
      createdAt: true, approvalRequestedAt: true, returnReason: true, reviewStartedAt: true,
      department: { select: { name: true, directorate: { select: { name: true } } } }
    }
  }) || [];
  const progress = await vacancyProgress.progressFor(vacancies, now);

  const items = [];
  for (const v of vacancies) {
    const next = progress.get(v.id)?.next;
    if (!next || ['checkOffer', 'approveOffer'].includes(next.kind)) continue; // offers are listed one by one below
    if (next.dhra && PRESENTING[next.dhra] && rank >= ROLE_RANK.Manager) {
      const how = PRESENTING[next.dhra];
      const what = how.what(next);
      const item = {
        key: how.key(v, next),
        kind: 'Present to EXCO',
        title: `${v.title} · ${what}`,
        context: `The ${what} is with you to present to EXCO. HR records EXCO’s decision with the final report and EXCO’s minute.`,
        vacancyId: v.id,
        jobRef: v.jobRef,
        tab: 'interviews',
        review: { type: 'exco', report: next.dhra, vacancyId: v.id, stageId: next.stageId || null, what },
        waiting: waitingLabel(next.since, now),
        since: next.since || null,
        notice: how.notice(v, next),
        remind: false
      };
      items.push(rank >= ROLE_RANK.Director ? item
        : viewOnly({ ...item, kind: 'With the DHRA for EXCO', context: `The ${what} is with the DHRA to present to EXCO. HR records EXCO’s decision.` }));
    }
    const mine = next.kind === 'resubmitVacancy' ? v.createdById === me || inAudience(next.role, rank, next.upTo) : inAudience(next.role, rank, next.upTo);
    if (!mine || next.excludeStaffIds?.includes(me)) continue;
    // Theirs only through the delegation, and it is the delegator's own
    // work: the delegator's authority can't approve it (workflowService.actingIds).
    if (borrowed(next.role) && next.excludeStaffIds?.includes(req.actingAsDelegateFor)) continue;
    const item = {
      key: `vacancy-${v.id}-${next.kind}`,
      kind: KIND_LABELS[next.kind] || next.short,
      title: `${v.title} · ${v.department?.name || ''}${v.department?.directorate?.name ? `, ${v.department.directorate.name}` : ''}`,
      context: next.text,
      vacancyId: v.id,
      jobRef: v.jobRef,
      tab: next.tab,
      review: REVIEW_KINDS[next.kind] ? { type: REVIEW_KINDS[next.kind], vacancyId: v.id } : null,
      waiting: waitingLabel(next.since, now),
      since: next.since || null,
      notice: APPROVAL_NOTICES[next.kind] ? { taskType: APPROVAL_NOTICES[next.kind], taskId: v.id, vacancyId: v.id } : null,
      ...(REVIEW_STEPS.has(next.kind) ? { remind: false } : {})
    };
    if (next.kind === 'approveVacancy') Object.assign(item, await sla('VacancyApproval', v.id, next.since, now));
    items.push(item);
  }

  // Interview panels waiting for the DHRA (Directors, or anyone acting for
  // one) - never the one who submitted it, nor on their delegated authority.
  // Managers see them, view-only.
  if (rank >= ROLE_RANK.Manager) {
    const panels = await prisma.interviewPanel.findMany({
      where: { nominationStatus: 'Submitted', ...(notConflicted ? { vacancyId: notConflicted } : {}) },
      select: {
        id: true, vacancyId: true, nominationSubmittedById: true, nominationSubmittedAt: true,
        vacancy: { select: { title: true, jobRef: true } }, _count: { select: { panelists: true } }
      }
    }) || [];
    for (const p of panels) {
      const dhra = rank >= ROLE_RANK.Director;
      if (dhra && (p.nominationSubmittedById === me || (req.actingAsDelegateFor && p.nominationSubmittedById === req.actingAsDelegateFor))) continue;
      const item = {
        key: `interview-panel-${p.id}`,
        kind: 'Interview panel approval',
        title: `${p.vacancy.title} · interview panel`,
        context: `${p._count?.panelists || 0} panelists proposed by HR. Approve the panel, change it, or return it with a reason.`,
        vacancyId: p.vacancyId,
        jobRef: p.vacancy.jobRef,
        tab: 'interviews',
        link: `/hr/vacancy/${p.vacancyId}?tab=interviews`,
        review: { type: 'interviewPanel', vacancyId: p.vacancyId, panelId: p.id },
        waiting: waitingLabel(p.nominationSubmittedAt, now),
        since: p.nominationSubmittedAt,
        notice: { taskType: 'InterviewPanelSubmitted', taskId: p.id, vacancyId: p.vacancyId }
      };
      items.push(dhra ? item : viewOnly({
        ...item, kind: 'Interview panel with the DHRA',
        context: `${p._count?.panelists || 0} panelists proposed by HR, waiting for the DHRA’s approval.`
      }));
    }
  }

  // Shortlisting committees waiting for the DHRA: Directors have them as
  // the vacancy's next step (approveCommittee, above); Managers see them,
  // view-only.
  if (rank >= ROLE_RANK.Manager && rank < ROLE_RANK.Director) {
    const exercises = await prisma.shortlistExercise.findMany({
      where: { nominationStatus: 'Submitted', ...(notConflicted ? { vacancyId: notConflicted } : {}) },
      select: {
        id: true, vacancyId: true, nominationSubmittedAt: true,
        vacancy: { select: { title: true, jobRef: true } }, _count: { select: { members: true } }
      }
    }) || [];
    for (const x of exercises) {
      items.push(viewOnly({
        key: `vacancy-${x.vacancyId}-approveCommittee`,
        kind: 'Committee with the DHRA',
        title: `${x.vacancy.title} · shortlisting committee`,
        context: `${x._count?.members || 0} members proposed by HR, waiting for the DHRA’s approval.`,
        vacancyId: x.vacancyId,
        jobRef: x.vacancy.jobRef,
        tab: 'committee',
        review: { type: 'committee', vacancyId: x.vacancyId },
        waiting: waitingLabel(x.nominationSubmittedAt, now),
        since: x.nominationSubmittedAt
      }));
    }
  }

  // A committee member, panelist or assessor handing over their place
  // (17 Dec 2026): a Principal HR Officer or above approves - never whoever
  // asked for it, nor on their authority.
  if (rank >= ROLE_RANK.Principal_HR_Officer) {
    const handovers = await prisma.seatHandover.findMany({
      where: { status: 'Pending', ...(notConflicted ? { vacancyId: notConflicted } : {}) },
      orderBy: { createdAt: 'asc' }
    }) || [];
    const vacancies = handovers.length
      ? await prisma.vacancy.findMany({ where: { id: { in: [...new Set(handovers.map((h) => h.vacancyId))] } }, select: { id: true, title: true, jobRef: true } }) || []
      : [];
    const PLACES = { Shortlisting: ['shortlisting committee', 'committee'], Interview: ['interview panel', 'interviews'], Stage: ['assessors', 'interviews'] };
    // The place being handed over (chair, secretary) and who asked, for the review.
    const idsOf = (kind) => handovers.filter((h) => h.kind === kind).map((h) => h.fromId);
    const [members, panelists, askers] = handovers.length ? await Promise.all([
      idsOf('Shortlisting').length ? prisma.shortlistMember.findMany({ where: { id: { in: idsOf('Shortlisting') } }, select: { id: true, isChair: true, isSecretary: true } }) : [],
      idsOf('Interview').length ? prisma.interviewPanelist.findMany({ where: { id: { in: idsOf('Interview') } }, select: { id: true, isChair: true, isSecretary: true } }) : [],
      prisma.staffUser.findMany({ where: { id: { in: handovers.map((h) => h.requestedById).filter(Boolean) } }, select: { id: true, name: true } })
    ]) : [[], [], []];
    const seatOf = (h) => ((h.kind === 'Shortlisting' ? members : h.kind === 'Interview' ? panelists : []) || []).find((x) => x.id === h.fromId) || null;
    for (const h of handovers) {
      if (h.requestedById && (h.requestedById === me || h.requestedById === req.actingAsDelegateFor)) continue;
      const v = vacancies.find((x) => x.id === h.vacancyId);
      const [what, tab] = PLACES[h.kind] || PLACES.Interview;
      items.push({
        key: `seat-handover-${h.id}`,
        kind: 'Handover approval',
        title: `${v?.title || 'Vacancy'} · ${what}`,
        context: `${h.fromName}'s place to ${h.name}${h.requestedVia === 'Link' ? ` - asked by ${h.fromName}` : ''}: ${h.reason}`,
        vacancyId: h.vacancyId,
        jobRef: v?.jobRef,
        tab,
        link: `/hr/vacancy/${h.vacancyId}?tab=${tab}`,
        review: {
          type: 'handover', id: h.id, vacancyId: h.vacancyId, kind: h.kind, what, tab,
          fromName: h.fromName, fromRole: seatOf(h)?.isChair ? 'Chair' : seatOf(h)?.isSecretary ? 'Secretary' : null,
          name: h.name, email: h.email, title: h.title || null, externalReason: h.externalReason || null, reason: h.reason,
          askedBy: h.requestedVia === 'Link' ? `${h.fromName}, on their link` : ((askers || []).find((a) => a.id === h.requestedById)?.name || 'HR'),
          askedAt: h.createdAt
        },
        waiting: waitingLabel(h.createdAt, now),
        since: h.createdAt,
        notice: { taskType: 'SeatHandoverRequested', taskId: h.id, vacancyId: h.vacancyId }
      });
    }
  }

  if (rank >= ROLE_RANK.Manager) {
    const offers = await prisma.offer.findMany({
      where: { status: 'Recommended', ...(notConflicted ? { application: { vacancyId: notConflicted } } : {}) },
      select: {
        id: true, recommendedById: true, recommendedDate: true, checkedById: true, checkedAt: true,
        recommendedBy: { select: { name: true } }, checkedBy: { select: { name: true } },
        application: { select: { id: true, vacancyId: true, candidate: { select: { fullName: true } }, vacancy: { select: { title: true, jobRef: true } } } }
      }
    }) || [];
    // A Principal HR Officer recommends, a Manager checks and forwards, a
    // Director approves - each offer is waiting on one of the last two.
    for (const o of offers) {
      const checking = !o.checkedAt;
      const role = checking ? 'Manager' : 'Director';
      if (!inAudience(role, rank, role)) continue;
      if (o.recommendedById === me || o.checkedById === me) continue;
      if (borrowed(role) && [o.recommendedById, o.checkedById].includes(req.actingAsDelegateFor)) continue;
      const day = (d) => (d ? ` on ${new Date(d).toDateString().slice(4)}` : '');
      items.push({
        key: `offer-${o.id}`,
        kind: checking ? 'Offer to check' : 'Offer approval',
        title: `${o.application.candidate.fullName} · ${o.application.vacancy.title}`,
        context: `Recommended by ${o.recommendedBy?.name || 'HR'}${day(o.recommendedDate)}`
          + (checking ? '. Check it and forward it to a Director for approval.' : `, checked by ${o.checkedBy?.name || 'a Manager'}${day(o.checkedAt)}.`),
        vacancyId: o.application.vacancyId,
        jobRef: o.application.vacancy.jobRef,
        tab: 'merit',
        review: { type: 'offer', offerId: o.id, applicationId: o.application.id, vacancyId: o.application.vacancyId },
        since: o.recommendedDate,
        notice: { taskType: 'OfferApproval', taskId: o.id },
        // The Manager's check is a review; the Directors' approval is reminded.
        ...(checking ? { remind: false } : {}),
        ...(await sla('OfferApproval', o.id, o.recommendedDate, now))
      });
    }

    const requests = await prisma.dataSubjectRequest.findMany({ where: { status: 'Pending' }, select: { id: true, createdAt: true } }) || [];
    for (const r of requests) {
      items.push({
        key: `data-request-${r.id}`,
        kind: 'Data request',
        title: 'A candidate asked for their data to be erased',
        context: 'Complete it, or refuse it with a reason, under Settings & data.',
        link: '/hr/settings',
        waiting: waitingLabel(r.createdAt, now),
        since: r.createdAt,
        notice: { taskType: 'DataErasureRequested', taskId: r.id },
        overdue: now - new Date(r.createdAt) > 30 * DAY
      });
    }
  }

  // Organisation approvals (orgApprovalService): each pending directorate,
  // department and position, except the viewer's own - one item per import
  // for what a spreadsheet import left pending.
  if (rank >= ROLE_RANK.Principal_HR_Officer && rank <= ROLE_RANK.Manager) {
    const pending = { where: { status: 'Pending', createdById: { not: me } } };
    const importSelect = { select: { id: true, fileName: true, createdAt: true, createdBy: { select: { name: true } } } };
    const [directorates, departments, positions] = await Promise.all([
      prisma.directorate.findMany({ ...pending, select: { id: true, code: true, name: true, createdAt: true, importId: true, import: importSelect, createdBy: { select: { name: true } } } }),
      prisma.department.findMany({ ...pending, select: { id: true, code: true, name: true, createdAt: true, importId: true, import: importSelect, createdBy: { select: { name: true } }, directorate: { select: { name: true, code: true } } } }),
      prisma.position.findMany({ ...pending, select: { id: true, code: true, name: true, level: true, createdAt: true, importId: true, import: importSelect, createdBy: { select: { name: true } }, department: { select: { name: true, directorate: { select: { name: true, code: true } } } } } })
    ]).then((lists) => lists.map((l) => l || []));

    const imports = new Map();
    // An import's items are all added at once and escalate together, so its
    // first item's deadline stands for the whole import.
    const fromImport = (row, type) => {
      const entry = imports.get(row.importId)
        || { ...row.import, counts: { directorate: 0, department: 0, position: 0 }, first: { taskType: `${type[0].toUpperCase()}${type.slice(1)}Approval`, id: row.id, since: row.createdAt } };
      entry.counts[type] += 1;
      imports.set(row.importId, entry);
    };
    for (const d of directorates) {
      if (d.importId) { fromImport(d, 'directorate'); continue; }
      items.push({
        key: `directorate-${d.id}`, kind: 'Directorate approval', title: `${d.name} (${d.code})`,
        context: `Added by ${d.createdBy?.name || 'HR'}.`, link: '/hr/organisation/directorates',
        review: { type: 'org', entity: 'directorate', id: d.id, name: d.name, rows: [['Code', d.code], ['Directorate', d.name]] },
        waiting: waitingLabel(d.createdAt, now),
        since: d.createdAt,
        notice: { taskType: 'DirectorateApproval', taskId: d.id },
        ...(await sla('DirectorateApproval', d.id, d.createdAt, now))
      });
    }
    for (const d of departments) {
      if (d.importId) { fromImport(d, 'department'); continue; }
      items.push({
        key: `department-${d.id}`, kind: 'Department approval', title: `${d.name} (${d.code}) ${d.directorate ? `under ${d.directorate.code}` : 'outside the directorates'}`,
        context: `Proposed by ${d.createdBy?.name || 'HR'}.`, link: '/hr/organisation/departments',
        review: { type: 'org', entity: 'department', id: d.id, name: d.name, rows: [['Code', d.code], ['Department', d.name], ['Directorate', d.directorate ? `${d.directorate.name} (${d.directorate.code})` : 'None']] },
        waiting: waitingLabel(d.createdAt, now),
        since: d.createdAt,
        notice: { taskType: 'DepartmentApproval', taskId: d.id },
        ...(await sla('DepartmentApproval', d.id, d.createdAt, now))
      });
    }
    for (const p of positions) {
      if (p.importId) { fromImport(p, 'position'); continue; }
      const where = `${p.department?.name || ''}${p.department?.directorate?.code ? `, ${p.department.directorate.code}` : ''}`;
      items.push({
        key: `position-${p.id}`, kind: 'Title approval', title: `${p.name}${p.code ? ` (${p.code})` : ''} · ${where}`,
        context: `Added by ${p.createdBy?.name || 'HR'}.`, link: '/hr/organisation/positions',
        review: { type: 'org', entity: 'position', id: p.id, name: p.name, rows: [['Code', p.code || '-'], ['Title', p.name], ['Department', where], ['Level', LEVEL_NAMES[p.level] || p.level]] },
        waiting: waitingLabel(p.createdAt, now),
        since: p.createdAt,
        notice: { taskType: 'PositionApproval', taskId: p.id },
        ...(await sla('PositionApproval', p.id, p.createdAt, now))
      });
    }
    for (const [importId, imp] of imports) {
      const parts = [['directorate', 'directorates'], ['department', 'departments'], ['position', 'positions']]
        .filter(([k]) => imp.counts[k]).map(([k, many]) => `${imp.counts[k]} ${imp.counts[k] === 1 ? k : many}`);
      items.push({
        key: `org-import-${importId}`, kind: 'Import approval', title: `${parts.join(', ')} from ${imp.fileName}`,
        context: `Imported by ${imp.createdBy?.name || 'HR'}.`, link: '/hr/organisation',
        review: { type: 'org', entity: 'import', id: importId, name: imp.fileName, rows: [['File', imp.fileName], ['Waiting', parts.join(', ')]] },
        waiting: waitingLabel(imp.createdAt, now),
        since: imp.createdAt,
        notice: { taskType: imp.first.taskType, taskId: imp.first.id, link: `org-import-${importId}` },
        ...(await sla(imp.first.taskType, imp.first.id, imp.first.since, now))
      });
    }
  }

  if (rank >= ROLE_RANK.HR_Officer && rank <= ROLE_RANK.Senior_HR_Officer) {
    const requests = await prisma.interviewRound.findMany({
      where: { status: 'Scheduled', candidateResponse: 'RescheduleRequested', ...(notConflicted ? { application: { vacancyId: notConflicted } } : {}) },
      select: {
        id: true, scheduledDate: true, candidateRespondedAt: true, candidateResponseNote: true,
        application: { select: { vacancyId: true, candidate: { select: { fullName: true } }, vacancy: { select: { title: true } } } }
      }
    }) || [];
    for (const r of requests) {
      items.push({
        key: `reschedule-${r.id}`,
        kind: 'Reschedule request',
        title: `${r.application.candidate.fullName} asked for another time`,
        context: `${r.application.vacancy.title}${r.candidateResponseNote ? ` · “${r.candidateResponseNote}”` : ''}`,
        link: `/hr/interviews?round=${r.id}`,
        waiting: waitingLabel(r.candidateRespondedAt, now)
      });
    }
  }

  // Internal candidates can't apply until HR has checked their UCAA
  // employment details - one item for all of them, for every HR role (any of
  // them may decide), with the count, while any are still waiting - unless
  // the check is switched off on a test server (utils/employmentCheck.js).
  if (rank >= ROLE_RANK.HR_Officer && employmentCheckRequired()) {
    const waiting = await internalVerification.waitingSummary(req);
    if (waiting.count) {
      items.push({
        key: 'employment-checks',
        kind: 'Employment checks',
        title: `${waiting.count} internal candidate${waiting.count === 1 ? '' : 's'} waiting for an employment check`,
        context: waiting.withApplications
          ? `${waiting.withApplications} applied before checks were required - they can't be shortlisted until verified.`
          : "They can't submit applications until their employment is verified.",
        link: '/hr/verification',
        count: waiting.count,
        waiting: waitingLabel(waiting.oldest, now),
        since: waiting.oldest
      });
    }
  }

  if (rank <= ROLE_RANK.Principal_HR_Officer) {
    for (const v of vacancies) {
      if (!['Open', 'PartiallyFilled'].includes(v.status) || !v.deadline) continue;
      const left = new Date(v.deadline) - now;
      if (left < 0 || left > 7 * DAY) continue;
      const days = Math.ceil(left / DAY);
      items.push({
        key: `closing-${v.id}`,
        kind: 'Applications close',
        title: `${v.title} · ${progress.get(v.id)?.counts.applicants || 0} applications so far`,
        context: days <= 1 ? 'Applications close today.' : `Applications close in ${days} days.`,
        vacancyId: v.id,
        jobRef: v.jobRef,
        tab: 'applicants',
        group: 'later',
        info: true
      });
    }
  }

  for (const item of items) item.group = group(item, now);
  const order = { overdue: 0, week: 1, later: 2 };
  items.sort((a, b) => order[a.group] - order[b.group]
    || (a.dueAt && b.dueAt ? new Date(a.dueAt) - new Date(b.dueAt) : a.dueAt ? -1 : b.dueAt ? 1 : 0));

  const vacancyIdFilter = notConflicted ? { vacancyId: notConflicted } : {};
  const [interviewsAhead, offersOut, applicationsRecent] = await Promise.all([
    prisma.interviewRound.count({ where: { status: 'Scheduled', scheduledDate: { gte: now, lt: new Date(now.getTime() + 7 * DAY) }, application: vacancyIdFilter } }),
    prisma.offer.count({ where: { status: 'Approved', application: vacancyIdFilter } }),
    prisma.application.count({ where: { status: { not: 'Draft' }, submittedDate: { gte: new Date(now.getTime() - 30 * DAY) }, ...vacancyIdFilter } })
  ]);
  const inProgress = vacancies.filter((v) => v.status !== 'Filled').length;

  return {
    items,
    figures: [
      { value: inProgress, label: inProgress === 1 ? 'vacancy in progress' : 'vacancies in progress' },
      { value: interviewsAhead || 0, label: 'interviews in the next 7 days' },
      { value: offersOut || 0, label: offersOut === 1 ? 'offer with a candidate' : 'offers with candidates' },
      { value: applicationsRecent || 0, label: 'applications in the last 30 days' }
    ],
    delegation: {
      actingFor: actingFor && delegatedRank > 0 ? { name: actingFor.delegator.name, role: actingFor.delegator.role, until: actingFor.endDate } : null,
      delegatedTo: delegatedTo ? { name: delegatedTo.delegate.name, until: delegatedTo.endDate } : null
    }
  };
}

module.exports = { forStaff, inAudience, KIND_LABELS, APPROVAL_NOTICES };
