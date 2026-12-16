const crypto = require('crypto');
const prisma = require('../config/db');
const signing = require('../services/reportSigningService');
const documents = require('../services/documentService');
const model = require('../models/shortlistCommitteeModel');
const vacancyModel = require('../models/vacancyModel');
const committee = require('../services/shortlistCommitteeService');
const workflow = require('../services/workflowService');
const { computeExperienceYears } = require('../services/screeningService');
const { sendMail } = require('../utils/mailer');
const { frontendUrl, internalFrontendUrl } = require('../config/frontendUrl');
const { externalSiteOpen } = require('../config/externalSite');
const { validateEmail } = require('../utils/validators');
const { internalDomains } = require('../services/entraAuthService');
const verification = require('../services/committeeVerificationService');
const { escapeHtml, formatWhen } = require('../utils/interviewFormat');
const { classifyError, sendError } = require('../utils/errorResponse');
const { broadcastDashboardEvent } = require('../realtime/dashboardSocket');
const { ROLE_RANK } = require('../middleware/auth');
const delegationModel = require('../models/delegationModel');
const { notify } = require('../services/notificationService');
const conflictOfInterest = require('../services/conflictOfInterestService');
const approvalNotices = require('../services/approvalNotificationService');
const internalVerification = require('../services/internalVerificationService');
const hiringManagers = require('../services/hiringManagerService');
const auditService = require('../services/auditService');
const seatHandovers = require('../services/seatHandoverService');
const { seatHolders } = require('../utils/seats');

// HR's side of the shortlisting committee (shortlistCommitteeService.js has
// the ranking rules). HR builds the assessment sheet, invites the committee,
// opens rating, moves to moderation and closes the exercise - but never
// rates, and can't reorder the committee's result. Since 15 Dec 2026 the
// result is the proposed interview shortlist: everyone the committee passed,
// in its order. A Principal HR Officer or Manager reviews it and sends it to
// the DHRA (sendToDhra), who presents the shortlisting report to EXCO; EXCO's
// decision (excoShortlistController) is the only approval.

// Statuses that mean a shortlist has already been approved and acted on.
const PAST_SHORTLIST = ['Shortlisted', 'InterviewScheduled', 'Interviewed', 'Offered'];

function parseVacancyId(req, res) {
  const id = Number(req.params.vacancyId);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: 'Invalid vacancy id' }); return null; }
  return id;
}

// On Internal Careers for a member with a UCAA address who signs in with
// Microsoft (its sign-in page is registered there - committeeVerificationService
// methodFor), and for everyone while the public site is closed
// (config/externalSite.js); otherwise the public site. The page works on either.
function linkFor(member) {
  const internal = !externalSiteOpen() || verification.methodFor(member) === 'microsoft';
  return `${internal ? internalFrontendUrl : frontendUrl}/shortlist-panel/${member.token}`;
}

function newToken() {
  return crypto.randomBytes(32).toString('hex');
}

// The members who rate: everyone but the secretary, whose role is
// administrative (UAT, 14 Dec 2026).
const ratersOf = (members) => (members || []).filter((m) => !m.isSecretary);
const TOO_FEW_RATERS = `at least ${committee.MIN_MEMBERS} members who rate applicants - the secretary doesn't rate`;

async function audit(vacancyId, action, performedById, payload) {
  await prisma.auditLog.create({ data: { entityType: 'Vacancy', entityId: vacancyId, action, performedById, payload } });
}

// Sends a member their private link. Never throws - HR gets the link back
// to pass on by hand if the email fails.
async function emailMember(member, vacancy, exercise, kind, { candidateName, note, pending } = {}) {
  const role = member.isChair ? 'as chair of the shortlisting committee'
    : member.isSecretary ? 'as secretary of the shortlisting committee' : 'as a member of the shortlisting committee';
  const reviewEnds = exercise.moderationDeadline ? ` The joint review ends by ${escapeHtml(formatWhen(exercise.moderationDeadline))}.` : '';
  const job = `<strong>${escapeHtml(vacancy.jobRef)} ${escapeHtml(vacancy.title)}</strong>`;
  // The joint review runs in two phases (16 Dec 2026): a discussion, in which
  // votes may change, then the chair's rulings on what is still split.
  // The report to sign once the exercise has closed (17 Dec 2026).
  const lead = kind === 'signReport' || kind === 'signReminder'
    ? signing.signRequest('shortlisting committee', job, { reminder: kind === 'signReminder' })
    : kind === 'moderation'
    ? `<p>Rating has closed for ${job}, and the committee's joint review is open. It runs in two steps:</p>
<p><strong>1. Discussion.</strong> Every member, you included, can see everyone's ratings and change their own vote on a disputed item,
giving a reason. Nobody rules yet.<br><strong>2. Your rulings.</strong> When the discussion is done, end it from your link - votes then
can't change - and rule on whatever is still split, with the committee's reason.${reviewEnds}</p>`
    : kind === 'review'
      ? `<p>Rating has closed for ${job}, and the committee's joint review is open.
Your link now shows every member's ratings. Where the committee disagreed on an essential criterion you can change your own vote, giving
your reason - every change is kept - until the chair ends the discussion. The chair then rules on whatever is still split.${reviewEnds}</p>`
    : kind === 'discussionEnded'
      ? `<p>The chair has ended the committee's discussion for ${job}. Votes can no longer be changed; the chair is now ruling on
${note || 'the items still split'}. Your link shows each ruling as it is made.</p>`
    : kind === 'discussionReopened'
      ? `<p>The committee's discussion for ${job} is open again${note ? `: ${escapeHtml(note.trim().replace(/\.+$/, ''))}` : ''}. You can change your own vote on any
item still split, giving your reason, until the chair ends the discussion.</p>`
    : kind === 'allSettled'
      ? `<p>Every item the committee disagreed on for ${job} is now settled. The exercise can be closed - by you${member.isChair ? ', the secretary' : ' or the chair'} from the link, or by HR.</p>`
    : kind === 'reminder'
      ? `<p>A reminder about the shortlisting committee for ${job}. Waiting for you:</p>
<ul>${(pending || []).map((p) => `<li>${escapeHtml(p)}</li>`).join('')}</ul>${reviewEnds ? `<p>${reviewEnds.trim()}</p>` : ''}`
    : kind === 'acting'
      ? `<p>The chair of the shortlisting committee for <strong>${escapeHtml(vacancy.jobRef)} ${escapeHtml(vacancy.title)}</strong> has a conflict
of interest for <strong>${escapeHtml(candidateName || 'one applicant')}</strong>. HR has asked you to rule, in the chair's place, on the items the
committee disagreed on for that applicant. You'll find them under "Disputed items" on your link.</p>`
      : kind === 'setup'
        ? (sheetEditor(member, exercise)
          ? `<p>The DHRA has approved the shortlisting committee for <strong>${escapeHtml(vacancy.jobRef)} ${escapeHtml(vacancy.title)}</strong>, with you ${member.isSecretary ? 'as secretary' : 'as chair'}.
Please use your link to check the assessment sheet - the criteria, their weights and how many members rate each applicant - make any changes, and
lock it. ${member.isChair ? 'You can then open rating' : 'The chair can then open rating'} once the application deadline has passed.</p>`
          : `<p>The DHRA has approved the shortlisting committee for <strong>${escapeHtml(vacancy.jobRef)} ${escapeHtml(vacancy.title)}</strong>, with you as chair.
The secretary prepares and locks the assessment sheet; once it is locked and the application deadline has passed, you can open rating from your link.
After rating you start the joint review on disputed items, and close the exercise.</p>`)
      : kind === 'secretary'
        ? `<p>Rating has closed for <strong>${escapeHtml(vacancy.jobRef)} ${escapeHtml(vacancy.title)}</strong>. Once the chair has settled any items the
committee disagreed on, you - or the chair - can close the exercise from your link.${reviewEnds}</p>`
    : member.isSecretary
      ? `<p>You have been invited ${role} for <strong>${escapeHtml(vacancy.jobRef)} ${escapeHtml(vacancy.title)}</strong>.
As secretary you don't rate the applicants: your link shows how the committee's rating stands, and at the end you - or the chair - close the
exercise.${exercise.ratingDeadline ? ` Ratings are due by ${escapeHtml(formatWhen(exercise.ratingDeadline))}.` : ''}</p>`
      : `<p>You have been invited ${role} for <strong>${escapeHtml(vacancy.jobRef)} ${escapeHtml(vacancy.title)}</strong>.
Please rate each applicant assigned to you against the job's requirements.${exercise.ratingDeadline ? ` Ratings are due by ${escapeHtml(formatWhen(exercise.ratingDeadline))}.` : ''}
Your ratings stay private from the other members, and you can change them until you submit.</p>`;
  try {
    // Committee links go out on the public site, so from SMTP_FROM_PUBLIC (utils/mailer.js).
    const info = await sendMail({
      from: 'public',
      to: member.email,
      subject: `${kind === 'signReport' || kind === 'signReminder' ? 'Shortlisting report to sign' : 'Shortlisting committee'} - ${vacancy.jobRef} ${vacancy.title}`,
      html: `<p>Dear ${escapeHtml(member.name)},</p>${lead}
<p>Your private link (please don't share it): <a href="${linkFor(member)}">${linkFor(member)}</a></p>
<p>UCAA Human Resources</p>`
    });
    return info !== null;
  } catch (err) {
    console.error(`Could not email shortlisting committee member ${member.email}:`, err.message);
    return false;
  }
}

// The committee's current ranking, from every rating on record.
async function computeRanking(exercise) {
  const assignments = await model.findAssignmentsForExercise(exercise.id);
  const ids = [...new Set(assignments.map((a) => a.applicationId))];
  const apps = ids.length ? await model.findForResults(ids) : [];
  const rows = committee.computeResults(exercise.criteria, apps.map((a) => ({
    applicationId: a.id,
    experienceYears: computeExperienceYears(a.candidate.workExperience || []),
    ratings: assignments.filter((x) => x.applicationId === a.id).map((x) => ({
      memberSubmitted: Boolean(x.member.submittedAt),
      conflict: Boolean(x.conflictAt),
      values: Object.fromEntries(x.ratings.map((r) => [r.criterionId, r.value]))
    }))
  })), exercise.decisions || [], { scoring: exercise.scoring || committee.SCORING });
  const appOf = new Map(apps.map((a) => [a.id, a]));
  const chair = (exercise.members || []).find((m) => m.isChair);
  // A vote changed at the joint review is shown with the reason for the
  // change, not the comment given with the vote it replaced (16 Dec 2026).
  const changes = (exercise.scoring || committee.SCORING) >= 2 ? (await model.findRatingChanges(exercise.id)) || [] : [];
  const changedReason = new Map(changes.map((h) => [`${h.assignmentId}:${h.criterionId}`, h.reason]));
  return {
    assignments,
    rows: rows.map((r) => {
      const raters = assignments.filter((x) => x.applicationId === r.applicationId).map((x) => ({
        memberId: x.member.id, name: x.member.name, conflict: Boolean(x.conflictAt), conflictReason: x.conflictReason,
        submitted: Boolean(x.member.submittedAt),
        ratings: Object.fromEntries(x.ratings.map((rt) => [rt.criterionId, { value: rt.value, comment: changedReason.get(`${x.id}:${rt.criterionId}`) ?? rt.comment }]))
      }));
      return {
        ...r,
        candidateName: appOf.get(r.applicationId)?.candidate.fullName,
        status: appOf.get(r.applicationId)?.status,
        raters,
        // Who may rule on this applicant's disputed items: the chair, unless
        // they declared a conflict for them - then the acting chair HR named.
        chairConflicted: Boolean(chair && raters.some((x) => x.memberId === chair.id && x.conflict)),
        actingChair: actingChairOf(exercise, r.applicationId, raters)
      };
    })
  };
}

// The member HR named to rule for one applicant in a conflicted chair's
// place - ignored if that member has since stood down from the applicant.
function actingChairOf(exercise, applicationId, raters) {
  const entry = (Array.isArray(exercise.actingChairs) ? exercise.actingChairs : []).find((a) => a.applicationId === applicationId);
  if (!entry) return null;
  const member = (exercise.members || []).find((m) => m.id === entry.memberId);
  if (!member || raters.some((x) => x.memberId === member.id && x.conflict)) return null;
  return { memberId: member.id, name: member.name };
}

// During rating: applicants left with fewer than two raters who can still
// rate them (conflicts), and who HR could add - members not already on
// them and not yet submitted.
function coverageOf(exercise, rows) {
  return rows
    .filter((r) => r.raters.filter((x) => !x.conflict).length < committee.MIN_RATERS)
    .map((r) => ({
      applicationId: r.applicationId,
      candidateName: r.candidateName,
      raters: r.raters.map((x) => ({ name: x.name, conflict: x.conflict })),
      available: ratersOf(exercise.members)
        .filter((m) => !m.submittedAt && !r.raters.some((x) => x.memberId === m.id))
        .map((m) => ({ id: m.id, name: m.name }))
    }));
}

function memberProgress(exercise, assignments) {
  const criterionIds = exercise.criteria.map((c) => c.id);
  // A substitute's seat holds the assignments a member before them submitted
  // (they stay under that member and count), so its progress counts them.
  const holders = seatHolders(exercise.members, exercise.formerMembers || []);
  const formerById = new Map((exercise.formerMembers || []).map((f) => [f.id, f]));
  return exercise.members.map((m) => {
    const mine = assignments.filter((a) => (holders.get(a.memberId) ?? a.memberId) === m.id);
    const done = mine.filter((a) => a.conflictAt || criterionIds.every((id) => a.ratings.some((r) => r.criterionId === id)));
    return {
      id: m.id, name: m.name, email: m.email, isChair: m.isChair, isSecretary: m.isSecretary, submittedAt: m.submittedAt, externalReason: m.externalReason,
      assigned: mine.length, completed: done.length, conflicts: mine.filter((a) => a.conflictAt).length,
      tookOverFrom: m.replacesId ? formerById.get(m.replacesId)?.name ?? null : null
    };
  });
}

// --- The nomination (FR-ATS-046) ---
// HR nominates the members and submits them; the DHRA - a Director, by own
// role or an active delegation from one - approves, returns them with a
// reason, or edits the list first (every DHRA change is audited). Rating
// opens only once approved. An HR change to the members after approval puts
// the nomination back to Draft, to be submitted again.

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

// Who is changing the members: 'dhra' while the nomination is with them,
// else 'hr'. Answers 409 (and returns null) for HR while it is submitted.
async function memberEditor(req, res, exercise) {
  if (exercise.status !== 'Setup') return 'hr';
  if (exercise.nominationStatus === 'Submitted') {
    if (await isDhra(req)) return 'dhra';
    res.status(409).json({ error: 'The nominations are with the DHRA for approval - only the DHRA can change the members now', code: 'NOMINATION_PENDING' });
    return null;
  }
  return 'hr';
}

async function afterMemberChange(req, exercise, editor, action, details) {
  if (exercise.status !== 'Setup') return;
  if (editor === 'dhra') {
    await audit(exercise.vacancyId, `DHRA ${action}`, req.user.id, { ...details, actingAsId: req.actingAsDelegateFor || null });
  } else if (exercise.nominationStatus === 'Approved') {
    await model.updateExercise(exercise.id, { nominationStatus: 'Draft', nominationDecidedAt: null, nominationDecidedById: null });
    await audit(exercise.vacancyId, 'Committee nomination reopened by a change to the members', req.user.id, { action, ...details });
  }
}

// GET - the exercise as HR sees it. Ratings stay out of view until rating
// closes; then the full ranking with each rater's view.
async function get(req, res) {
  const vacancyId = parseVacancyId(req, res);
  if (!vacancyId) return;
  const vacancy = await vacancyModel.findById(vacancyId);
  if (!vacancy) return res.status(404).json({ error: 'Vacancy not found' });
  const [exercise, pool] = await Promise.all([model.findExerciseByVacancy(vacancyId), model.findPool(vacancyId)]);

  const base = {
    vacancy: { id: vacancy.id, jobRef: vacancy.jobRef, title: vacancy.title, positionsRequired: vacancy.positionsRequired, deadline: vacancy.deadline },
    poolCount: pool.length,
    // UCAA's email domains - the members form treats any other address as
    // someone from outside UCAA, who needs a reason (memberRules).
    internalDomains: internalDomains(),
    // Internal applicants whose employment HR hasn't verified - they applied
    // before that was required, and proposing a shortlist that includes them
    // is refused (workflowService.assertCanShortlist). Warned about up front.
    unverifiedInternal: await internalVerification.unverifiedApplicants(vacancyId, ['UnderReview', 'ShortlistProposed'])
  };
  if (!exercise) return res.json({ ...base, exercise: null, defaultCriteria: committee.defaultCriteria(vacancy) });

  const { assignments, rows } = exercise.status === 'Setup' ? { assignments: [], rows: [] } : await computeRanking(exercise);
  const showResults = ['Moderation', 'Closed'].includes(exercise.status);
  const { members, decisions, formerMembers, ...rest } = exercise;
  const peopleIds = [exercise.nominationSubmittedById, exercise.nominationDecidedById].filter(Boolean);
  const people = peopleIds.length ? await prisma.staffUser.findMany({ where: { id: { in: peopleIds } }, select: { id: true, name: true } }) : [];
  res.json({
    ...base,
    exercise: {
      ...rest,
      nominationSubmittedBy: people.find((p) => p.id === exercise.nominationSubmittedById) || null,
      nominationDecidedBy: people.find((p) => p.id === exercise.nominationDecidedById) || null,
      // The submitter can't decide it (decideNomination) - the page says so
      // instead of offering Approve and refusing it.
      nominationSubmittedByYou: Boolean(exercise.nominationSubmittedById) && exercise.nominationSubmittedById === req.user.id,
      members: memberProgress(exercise, assignments),
      // Who handed over their place, and every handover asked for (17 Dec 2026).
      formerMembers: seatHandovers.formerSeats(formerMembers),
      handovers: await seatHandovers.forSource('Shortlisting', exercise.id),
      decisions,
      proposedCount: await model.countByStatus(vacancyId, ['ShortlistProposed']),
      approvedCount: await model.countByStatus(vacancyId, PAST_SHORTLIST),
      // The proposed interview shortlist (everyone passed, still in the pool)
      // and when it went to the DHRA (sendToDhra).
      passedToSend: exercise.status === 'Closed' ? (await passedInPool(vacancyId)).length : 0,
      sentToDhra: exercise.status === 'Closed' ? await sentToDhraOf(vacancyId) : null,
      results: showResults ? rows : null,
      // Members' changes of their own votes at the joint review (scoring 2).
      ratingChanges: showResults && (exercise.scoring || committee.SCORING) >= 2
        ? ((await model.findRatingChanges(exercise.id)) || []).map((h) => ({
          applicationId: h.assignment.applicationId, criterionId: h.criterionId, name: h.memberName,
          from: h.fromValue, to: h.toValue, reason: h.reason, at: h.changedAt
        }))
        : [],
      coverage: exercise.status === 'Rating' ? coverageOf(exercise, rows) : null,
      disputedCount: showResults ? rows.filter((r) => r.band === 'Disputed').length : null
    }
  });
}

// When the shortlist went to the DHRA, and by whom - read from the
// applications sendToDhra moved (null before it was sent).
async function sentToDhraOf(vacancyId) {
  const first = await prisma.application.findFirst({
    where: { vacancyId, status: { in: PAST_SHORTLIST }, shortlistApprovedAt: { not: null } },
    orderBy: { shortlistApprovedAt: 'desc' },
    select: { shortlistApprovedAt: true, shortlistApprovedById: true }
  });
  if (!first) return null;
  const by = first.shortlistApprovedById
    ? await prisma.staffUser.findUnique({ where: { id: first.shortlistApprovedById }, select: { id: true, name: true } })
    : null;
  return { at: first.shortlistApprovedAt, by };
}

// POST - sets up the exercise with the default sheet. Needs Begin Review
// done (the pool is the screened applications).
async function create(req, res) {
  const vacancyId = parseVacancyId(req, res);
  if (!vacancyId) return;
  const vacancy = await vacancyModel.findById(vacancyId);
  if (!vacancy) return res.status(404).json({ error: 'Vacancy not found' });
  if (!vacancy.reviewStartedAt) return res.status(422).json({ error: 'Begin Review first - the committee assesses the screened applications' });
  if (await model.findExerciseByVacancy(vacancyId)) return res.status(409).json({ error: 'This vacancy already has a shortlisting committee' });
  if (await model.countByStatus(vacancyId, ['ShortlistProposed', ...PAST_SHORTLIST])) {
    return res.status(409).json({ error: 'A shortlist has already been proposed for this vacancy by hand' });
  }
  try {
    await model.createExercise({ vacancyId, criteria: committee.defaultCriteria(vacancy), createdById: req.user.id });
  } catch (err) {
    if (err.code === 'P2002') return res.status(409).json({ error: 'This vacancy already has a shortlisting committee' });
    throw err;
  }
  await audit(vacancyId, 'Shortlisting committee set up', req.user.id, {});
  return get(req, res);
}

async function loadExercise(req, res, allowed) {
  const vacancyId = parseVacancyId(req, res);
  if (!vacancyId) return null;
  const exercise = await model.findExerciseByVacancy(vacancyId);
  if (!exercise) { res.status(404).json({ error: 'This vacancy has no shortlisting committee' }); return null; }
  if (allowed && !allowed.includes(exercise.status)) {
    res.status(422).json({ error: `Not possible while the exercise is at "${exercise.status}"` });
    return null;
  }
  return exercise;
}

// The assessment sheet (UAT, 14 Dec 2026): the secretary edits it from their
// link - the chair when there is no secretary - and HR can too; it is locked
// before rating opens (sheetLockedAt), and has to be unlocked to change it.
const SHEET_FIELDS = ['criteria', 'ratersPerApplicant', 'calibrationCount'];
const sheetEditor = (member, exercise) => member.isSecretary || (member.isChair && !exercise.members.some((m) => m.isSecretary));

/** The sheet fields of `body` as data to save, or { status, error, code }. Throws on a bad criteria list. */
function sheetChanges(exercise, body) {
  if (exercise.status !== 'Setup') return { status: 422, error: 'The assessment sheet is locked once rating opens' };
  if (exercise.sheetLockedAt) {
    return { status: 409, code: 'SHEET_LOCKED', error: `The assessment sheet is locked${exercise.sheetLockedBy ? ` (by ${exercise.sheetLockedBy})` : ''} - unlock it to make changes` };
  }
  const data = {};
  if ('criteria' in body) data.criteria = committee.normalizeCriteria(body.criteria);
  if ('ratersPerApplicant' in body) {
    const n = Number(body.ratersPerApplicant);
    if (!Number.isInteger(n) || n < committee.MIN_MEMBERS || n > 15) return { status: 400, error: `Raters per applicant must be ${committee.MIN_MEMBERS} to 15` };
    data.ratersPerApplicant = n;
  }
  if ('calibrationCount' in body) {
    const n = Number(body.calibrationCount);
    if (!Number.isInteger(n) || n < 0 || n > 50) return { status: 400, error: 'The calibration set must be 0 to 50 applicants' };
    data.calibrationCount = n;
  }
  return { data };
}

/** Locks (lock true) or unlocks the sheet in Setup. byName: who, for the audit. Returns { status, body? }. */
async function setSheetLock(exercise, lock, { byName, staffId = null }) {
  if (exercise.status !== 'Setup') return { status: 422, body: { error: 'The assessment sheet was locked when rating opened' } };
  if (lock && !exercise.criteria.some((c) => c.kind === 'Essential')) {
    return { status: 422, body: { error: 'Add at least one Essential criterion before locking the sheet' } };
  }
  const moved = await prisma.shortlistExercise.updateMany({
    where: { id: exercise.id, status: 'Setup', sheetLockedAt: lock ? null : { not: null } },
    data: lock ? { sheetLockedAt: new Date(), sheetLockedBy: byName } : { sheetLockedAt: null, sheetLockedBy: null }
  });
  if (moved.count === 0) return { status: 409, body: { error: lock ? 'The assessment sheet is already locked' : 'The assessment sheet is not locked' } };
  await audit(exercise.vacancyId, `Assessment sheet ${lock ? 'locked' : 'unlocked'} by ${byName}`, staffId, lock
    ? { criteria: exercise.criteria, ratersPerApplicant: exercise.ratersPerApplicant, calibrationCount: exercise.calibrationCount } : {});
  broadcastDashboardEvent('ShortlistCommitteeUpdated', { vacancyId: exercise.vacancyId });
  return { status: 200 };
}

const hrName = (req) => `${req.user.name || 'HR'} (HR)`;

// POST / DELETE sheet/lock - HR locks or unlocks the sheet (the secretary does it from their link).
async function lockSheet(req, res) {
  const exercise = await loadExercise(req, res, ['Setup']);
  if (!exercise) return;
  const result = await setSheetLock(exercise, req.method !== 'DELETE', { byName: hrName(req), staffId: req.user.id });
  if (result.status !== 200) return res.status(result.status).json(result.body);
  return get(req, res);
}

// PATCH - the sheet and panel sizes (Setup), the rating deadline
// (Setup/Rating), the joint review deadline and access end (until closed).
async function update(req, res) {
  const untilClosed = 'accessExpiresAt' in req.body || 'moderationDeadline' in req.body;
  const exercise = await loadExercise(req, res, untilClosed ? ['Setup', 'Rating', 'Moderation'] : ['Setup', 'Rating']);
  if (!exercise) return;
  const data = {};
  try {
    if (SHEET_FIELDS.some((f) => f in req.body)) {
      const sheet = sheetChanges(exercise, req.body);
      if (sheet.error) return res.status(sheet.status).json({ error: sheet.error, ...(sheet.code ? { code: sheet.code } : {}) });
      Object.assign(data, sheet.data);
    }
    if ('ratingDeadline' in req.body) {
      const d = req.body.ratingDeadline ? new Date(req.body.ratingDeadline) : null;
      if (d && Number.isNaN(d.getTime())) return res.status(400).json({ error: 'Invalid rating deadline' });
      data.ratingDeadline = d;
    }
    if ('moderationDeadline' in req.body) {
      const d = req.body.moderationDeadline ? new Date(req.body.moderationDeadline) : null;
      if (d && Number.isNaN(d.getTime())) return res.status(400).json({ error: 'Invalid joint review deadline' });
      const ratingBy = 'ratingDeadline' in data ? data.ratingDeadline : exercise.ratingDeadline;
      if (d && ratingBy && d <= new Date(ratingBy)) return res.status(400).json({ error: 'The joint review deadline must come after the rating deadline' });
      data.moderationDeadline = d;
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
  await model.updateExercise(exercise.id, data);
  if ('accessExpiresAt' in data) {
    await audit(exercise.vacancyId, 'Shortlisting committee access end set', req.user.id, { accessExpiresAt: data.accessExpiresAt });
  }
  return get(req, res);
}

const MIN_EXTERNAL_REASON = 10;
const isInternalEmail = (email) => internalDomains().includes(email.split('@')[1]);

// Who may sit on the committee: anyone at UCAA, HR included; someone from
// outside only as a special case, with the reason. Never an applicant for
// the vacancy. Returns { error, status } or { externalReason }.
async function memberRules(exercise, email, externalReasonInput) {
  const applicant = await prisma.application.findFirst({
    where: { vacancyId: exercise.vacancyId, status: { not: 'Draft' }, candidate: { email } }, select: { id: true }
  });
  if (applicant) return { status: 422, error: 'This person has applied for this vacancy, so they cannot sit on its committee' };
  if (isInternalEmail(email)) return { externalReason: null };
  const reason = typeof externalReasonInput === 'string' ? externalReasonInput.trim().slice(0, 2000) : '';
  if (reason.length < MIN_EXTERNAL_REASON) {
    return {
      status: 422, code: 'EXTERNAL_REASON_REQUIRED',
      error: 'This is not a UCAA address. A member from outside UCAA is a special case - give the reason they are needed.'
    };
  }
  return { externalReason: reason };
}

// POST members - anyone at UCAA, HR included; an outsider with a reason.
async function addMember(req, res) {
  const exercise = await loadExercise(req, res, ['Setup']);
  if (!exercise) return;
  const editor = await memberEditor(req, res, exercise);
  if (!editor) return;
  const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (name.length < 2) return res.status(400).json({ error: 'Enter the member\'s name' });
  if (!validateEmail(email)) return res.status(400).json({ error: 'Enter a valid email - the member\'s private link is sent there' });
  if (exercise.members.some((m) => m.email.toLowerCase() === email)) return res.status(409).json({ error: 'This person is already on the committee' });
  const rules = await memberRules(exercise, email, req.body.externalReason);
  if (rules.error) return res.status(rules.status).json({ error: rules.error, ...(rules.code ? { code: rules.code } : {}) });

  if (req.body.isChair) await model.clearChair(exercise.id);
  await model.createMember({
    exerciseId: exercise.id, name, email, isChair: Boolean(req.body.isChair), token: newToken(), externalReason: rules.externalReason
  });
  if (rules.externalReason) {
    await audit(exercise.vacancyId, 'External shortlisting committee member added', req.user.id, { name, email, reason: rules.externalReason });
  }
  await afterMemberChange(req, exercise, editor, 'added a committee member', { name, email, isChair: Boolean(req.body.isChair) });
  return get(req, res);
}

async function loadMember(req, res, allowed) {
  const exercise = await loadExercise(req, res, allowed);
  if (!exercise) return {};
  const member = exercise.members.find((m) => m.id === Number(req.params.memberId));
  if (!member) { res.status(404).json({ error: 'Committee member not found' }); return {}; }
  return { exercise, member };
}

// PATCH member - make chair (any time before closing); name/email in Setup.
async function updateMember(req, res) {
  const { exercise, member } = await loadMember(req, res, ['Setup', 'Rating', 'Moderation']);
  if (!member) return;
  const editor = await memberEditor(req, res, exercise);
  if (!editor) return;
  const data = {};
  if ('name' in req.body || 'email' in req.body) {
    if (exercise.status !== 'Setup') return res.status(422).json({ error: 'Members can only be edited before rating opens' });
    if ('name' in req.body) {
      const name = String(req.body.name || '').trim();
      if (name.length < 2) return res.status(400).json({ error: 'Enter the member\'s name' });
      data.name = name;
    }
    if ('email' in req.body) {
      const email = String(req.body.email || '').trim().toLowerCase();
      if (!validateEmail(email)) return res.status(400).json({ error: 'Enter a valid email' });
      if (exercise.members.some((m) => m.id !== member.id && m.email.toLowerCase() === email)) {
        return res.status(409).json({ error: 'This person is already on the committee' });
      }
      const rules = await memberRules(exercise, email, req.body.externalReason ?? member.externalReason);
      if (rules.error) return res.status(rules.status).json({ error: rules.error, ...(rules.code ? { code: rules.code } : {}) });
      data.email = email;
      data.externalReason = rules.externalReason;
    }
  }
  // The secretary rates nobody, so who it is is settled before rating opens
  // (applicants are given out then).
  const secretaryChange = (typeof req.body.isSecretary === 'boolean' && req.body.isSecretary !== member.isSecretary)
    || (req.body.isChair === true && member.isSecretary);
  if (secretaryChange && exercise.status !== 'Setup') {
    return res.status(422).json({ error: 'The secretary doesn\'t rate applicants, so the secretary can only be changed before rating opens' });
  }
  if (req.body.isChair === true) {
    await model.clearChair(exercise.id);
    data.isChair = true;
    data.isSecretary = false; // one person isn't both
  }
  // The secretary (UAT, 3 Dec 2026): set like the chair, at most one, never
  // the chair; false takes the role away.
  if (typeof req.body.isSecretary === 'boolean' && !data.isChair) {
    if (req.body.isSecretary && member.isChair) return res.status(422).json({ error: 'The chair cannot also be the secretary - choose another member' });
    if (req.body.isSecretary) await model.clearSecretary(exercise.id);
    if (req.body.isSecretary !== member.isSecretary) data.isSecretary = req.body.isSecretary;
  }
  await model.updateMember(member.id, data);
  if (data.isChair) await audit(exercise.vacancyId, 'Shortlisting committee chair changed', req.user.id, { memberId: member.id, name: member.name });
  if ('isSecretary' in data && !data.isChair) {
    await audit(exercise.vacancyId, data.isSecretary ? 'Shortlisting committee secretary named' : 'Shortlisting committee secretary removed', req.user.id, { memberId: member.id, name: member.name });
  }
  if (Object.keys(data).length) {
    await afterMemberChange(req, exercise, editor, data.email || data.name ? 'replaced or edited a committee member' : data.isChair ? 'changed the chair' : 'changed the secretary',
      { memberId: member.id, before: { name: member.name, email: member.email }, after: { name: data.name ?? member.name, email: data.email ?? member.email } });
  }
  return get(req, res);
}

async function removeMember(req, res) {
  const { exercise, member } = await loadMember(req, res, ['Setup']);
  if (!member) return;
  const editor = await memberEditor(req, res, exercise);
  if (!editor) return;
  await model.deleteMember(member.id);
  await afterMemberChange(req, exercise, editor, 'removed a committee member', { memberId: member.id, name: member.name, email: member.email });
  return get(req, res);
}

// POST member link - a fresh link (the old one stops working), emailed and
// returned so HR can pass it on another way.
async function reissueLink(req, res) {
  const { exercise, member } = await loadMember(req, res, ['Setup', 'Rating', 'Moderation']);
  if (!member) return;
  if (exercise.status === 'Setup' && !(setupAccess(exercise, member))) {
    return res.status(422).json({ error: 'Before rating opens only the chair and the secretary have a link, once the DHRA has approved the committee' });
  }
  const updated = await model.updateMember(member.id, { token: newToken() });
  const vacancy = await vacancyModel.findById(exercise.vacancyId);
  const emailed = await emailMember(updated, vacancy, exercise, exercise.status === 'Setup' ? 'setup' : exercise.status === 'Moderation' && updated.isChair ? 'moderation' : 'invite');
  res.status(201).json({ url: linkFor(updated), emailed });
}

// Before rating opens, the chair's and the secretary's links work once the
// DHRA has approved the committee (UAT, 14 Dec 2026) - for the sheet and opening.
const setupAccess = (exercise, member) => exercise.nominationStatus === 'Approved' && (member.isChair || member.isSecretary);

// Opening rating - HR's, or the chair's on their link (UAT, 14 Dec 2026):
// needs the sheet locked; assigns applicants and invites the committee.
// Returns { status, body }.
async function openRatingFor(req, exercise, { staffId = null, byName = null } = {}) {
  const refuse = (status, error, code) => ({ status, body: { error, ...(code ? { code } : {}) } });
  const vacancy = await vacancyModel.findById(exercise.vacancyId);
  if (vacancy.deadline && new Date(vacancy.deadline) > new Date()) {
    return refuse(422, 'Rating can open once the application deadline has passed, so every applicant is assessed');
  }
  if (ratersOf(exercise.members).length < committee.MIN_MEMBERS) return refuse(422, `The committee needs ${TOO_FEW_RATERS}`);
  if (exercise.members.filter((m) => m.isChair).length !== 1) return refuse(422, 'Choose a chair');
  if (!exercise.criteria.some((c) => c.kind === 'Essential')) return refuse(422, 'Add at least one Essential criterion');
  if (exercise.nominationStatus !== 'Approved') return refuse(422, 'The DHRA must approve the committee before rating opens', 'NOMINATION_NOT_APPROVED');
  if (!exercise.sheetLockedAt) return refuse(422, 'The secretary (or HR) must lock the assessment sheet before rating opens', 'SHEET_NOT_LOCKED');
  if (await model.countByStatus(vacancy.id, ['ShortlistProposed', ...PAST_SHORTLIST])) {
    return refuse(409, 'A shortlist has already been proposed for this vacancy by hand');
  }
  const pool = await model.findPool(vacancy.id);
  if (pool.length === 0) return refuse(422, 'There are no screened applications to assess');
  // Checked when each member was added, but someone nominated early can
  // have applied since - they must not assess their rivals.
  const applicant = await conflictOfInterest.applicantAmong(vacancy.id, exercise.members);
  if (applicant) {
    return refuse(422, `${applicant.name} has applied for this vacancy since being nominated - take them off the committee before rating opens`, 'MEMBER_IS_APPLICANT');
  }

  const moved = await model.moveExercise(exercise.id, 'Setup', { status: 'Rating', ratingOpenedAt: new Date(), ratingOpenedById: staffId });
  if (moved.count === 0) return refuse(409, 'Rating has already been opened');
  // The secretary rates nobody, so is given nobody.
  const plan = committee.planAssignments(pool.map((a) => a.id), ratersOf(exercise.members).map((m) => m.id), exercise);
  await model.createAssignments(plan);

  const links = [];
  for (const m of exercise.members) {
    const emailed = await emailMember(m, vacancy, exercise, 'invite');
    links.push({ memberId: m.id, name: m.name, emailed, url: emailed ? undefined : linkFor(m) });
  }
  // The calibration set is drawn at random, so record which it was.
  const calibrationSet = [...new Set(plan.filter((p) => p.calibration).map((p) => p.applicationId))];
  await audit(vacancy.id, byName ? `Shortlisting committee rating opened by ${byName}` : 'Shortlisting committee rating opened', staffId, { applicants: pool.length, members: exercise.members.length, calibrationSet });
  await hiringManagers.notify(vacancy, 'shortlistingStarted', { count: pool.length });
  broadcastDashboardEvent('ShortlistCommitteeUpdated', { vacancyId: vacancy.id });
  return { status: 200, body: { applicants: pool.length, assignments: plan.length, links } };
}

// POST open - HR opens rating (the chair can, from their link).
async function openRating(req, res) {
  const exercise = await loadExercise(req, res, ['Setup']);
  if (!exercise) return;
  const result = await openRatingFor(req, exercise, { staffId: req.user.id });
  res.status(result.status).json(result.body);
}

// POST assignments - an extra rater for one applicant (e.g. after
// conflicts left too few - GET's `coverage` lists them). The member is
// told by email.
async function addAssignment(req, res) {
  const exercise = await loadExercise(req, res, ['Rating']);
  if (!exercise) return;
  const member = exercise.members.find((m) => m.id === Number(req.body.memberId));
  if (!member) return res.status(404).json({ error: 'Committee member not found' });
  if (member.submittedAt) return res.status(422).json({ error: `${member.name} has already submitted their ratings` });
  if (member.isSecretary) return res.status(422).json({ error: 'The secretary doesn\'t rate applicants - choose another member' });
  const applicationId = Number(req.body.applicationId);
  const assignments = await model.findAssignmentsForExercise(exercise.id);
  if (!assignments.some((a) => a.applicationId === applicationId)) return res.status(404).json({ error: 'That applicant is not in this exercise' });
  if (assignments.some((a) => a.applicationId === applicationId && a.memberId === member.id)) {
    return res.status(409).json({ error: `${member.name} already rates this applicant` });
  }
  await model.createAssignments([{ memberId: member.id, applicationId, calibration: false }]);
  const vacancy = await vacancyModel.findById(exercise.vacancyId);
  const candidateName = (await model.findForResults([applicationId]))[0]?.candidate.fullName;
  try {
    await sendMail({
      from: 'public',
      to: member.email,
      subject: `Shortlisting committee - one more applicant to rate (${vacancy.jobRef})`,
      html: `<p>Dear ${escapeHtml(member.name)},</p><p>HR has added <strong>${escapeHtml(candidateName || 'an applicant')}</strong> to your list for
${escapeHtml(vacancy.jobRef)} ${escapeHtml(vacancy.title)}, because other members stood down. Please rate them before you submit.</p>
<p>Your link: <a href="${linkFor(member)}">${linkFor(member)}</a></p><p>UCAA Human Resources</p>`
    });
  } catch (err) {
    console.error(`Could not email ${member.email} about an added applicant:`, err.message);
  }
  broadcastDashboardEvent('ShortlistCommitteeUpdated', { vacancyId: exercise.vacancyId });
  return get(req, res);
}

// PUT acting-chairs { applicationId, memberId|null } - when the chair has a
// conflict of interest for an applicant, HR names another member to rule on
// that applicant's disputed items. Never the chair; never someone who stood
// down from that applicant.
async function setActingChair(req, res) {
  const exercise = await loadExercise(req, res, ['Rating', 'Moderation']);
  if (!exercise) return;
  const applicationId = Number(req.body.applicationId);
  const assignments = await model.findAssignmentsForExercise(exercise.id);
  const forApplicant = assignments.filter((a) => a.applicationId === applicationId);
  if (forApplicant.length === 0) return res.status(404).json({ error: 'That applicant is not in this exercise' });

  const others = (Array.isArray(exercise.actingChairs) ? exercise.actingChairs : []).filter((a) => a.applicationId !== applicationId);
  let member = null;
  if (req.body.memberId != null) {
    member = exercise.members.find((m) => m.id === Number(req.body.memberId));
    if (!member) return res.status(404).json({ error: 'Committee member not found' });
    if (member.isChair) return res.status(422).json({ error: 'The chair already rules unless they have a conflict - choose another member' });
    if (forApplicant.some((a) => a.memberId === member.id && a.conflictAt)) {
      return res.status(422).json({ error: `${member.name} stood down from this applicant` });
    }
    others.push({ applicationId, memberId: member.id });
  }
  await model.updateExercise(exercise.id, { actingChairs: others });
  await audit(exercise.vacancyId, 'Shortlisting committee acting chair named', req.user.id, { applicationId, memberId: member?.id || null });

  if (member && exercise.status === 'Moderation') {
    const vacancy = await vacancyModel.findById(exercise.vacancyId);
    const apps = await model.findForResults([applicationId]);
    await emailMember(member, vacancy, exercise, 'acting', { candidateName: apps[0]?.candidate.fullName });
  }
  broadcastDashboardEvent('ShortlistCommitteeUpdated', { vacancyId: exercise.vacancyId });
  return get(req, res);
}

// POST moderation - closes rating. Members who haven't submitted don't count;
// HR has to confirm that (force).
// Closing rating and starting the joint review - HR's, or the chair's on
// their link (UAT, 14 Dec 2026; the chair can't close it over members who
// haven't submitted - only HR, with force). Returns { status, body? }.
async function startModerationFor(req, exercise, { staffId = null, byName = null, force = false } = {}) {
  // Members with applicants to rate - not the secretary, who has none.
  const given = new Set((await model.findAssignmentsForExercise(exercise.id)).map((a) => a.memberId));
  const pending = exercise.members.filter((m) => !m.submittedAt && given.has(m.id));
  if (pending.length && !force) {
    return {
      status: 409,
      body: {
        error: `${pending.map((m) => m.name).join(', ')} ha${pending.length === 1 ? 's' : 've'} not submitted - their ratings won't count if you close rating now`,
        code: 'MEMBERS_NOT_SUBMITTED', pending: pending.map((m) => m.name)
      }
    };
  }
  const moved = await model.moveExercise(exercise.id, 'Rating', { status: 'Moderation', moderationStartedAt: new Date(), moderationStartedById: staffId });
  if (moved.count === 0) return { status: 409, body: { error: 'Rating has already closed' } };

  const { rows } = await computeRanking(exercise);
  const disputed = rows.filter((r) => r.band === 'Disputed').length;
  const chair = exercise.members.find((m) => m.isChair);
  const vacancy = await vacancyModel.findById(exercise.vacancyId);
  if (chair && disputed > 0) await emailMember(chair, vacancy, exercise, 'moderation');
  // The secretary closes it with the chair.
  const secretary = exercise.members.find((m) => m.isSecretary && !given.has(m.id));
  if (secretary) await emailMember(secretary, vacancy, exercise, 'secretary');
  // Scoring 2: every member may change their own vote on a disputed item at
  // the joint review, so every member is told it is open.
  if (disputed > 0 && (exercise.scoring || committee.SCORING) >= 2) {
    for (const m of exercise.members.filter((x) => !x.isChair && x.submittedAt)) await emailMember(m, vacancy, exercise, 'review');
  }
  // Acting chairs named during rating, for disputed applicants only.
  for (const r of rows.filter((x) => x.band === 'Disputed' && x.chairConflicted && x.actingChair)) {
    const acting = exercise.members.find((m) => m.id === r.actingChair.memberId);
    if (acting) await emailMember(acting, vacancy, exercise, 'acting', { candidateName: r.candidateName });
  }
  await audit(exercise.vacancyId, byName ? `Shortlisting committee moderation started by ${byName}` : 'Shortlisting committee moderation started', staffId, { notSubmitted: pending.map((m) => m.name), disputed });
  broadcastDashboardEvent('ShortlistCommitteeUpdated', { vacancyId: exercise.vacancyId });
  return { status: 200 };
}

async function startModeration(req, res) {
  const exercise = await loadExercise(req, res, ['Rating']);
  if (!exercise) return;
  const result = await startModerationFor(req, exercise, { staffId: req.user.id, force: req.body.force === true });
  if (result.status !== 200) return res.status(result.status).json(result.body);
  return get(req, res);
}

// Closing - HR's, or the chair's or secretary's on their link (UAT, 14 Dec
// 2026): snapshots the ranking onto the applications. Every dispute must be
// settled by the chair first. Returns { status: 200 } or { status, body }.
async function closeExercise(req, exercise, { staffId = null, byName = null } = {}) {
  const { rows } = await computeRanking(exercise);
  const disputed = rows.filter((r) => r.band === 'Disputed');
  if (disputed.length) {
    return { status: 422, body: { error: `The chair still has ${disputed.length} disputed applicant(s) to settle`, disputed: disputed.map((r) => r.candidateName) } };
  }
  // One transaction: the exercise closes only together with the ranking on
  // every application, so a failed write leaves it in Moderation to retry.
  const closed = await prisma.$transaction(async (tx) => {
    const moved = await tx.shortlistExercise.updateMany({
      where: { id: exercise.id, status: 'Moderation' },
      data: { status: 'Closed', closedAt: new Date(), closedById: staffId }
    });
    if (moved.count === 0) return false;
    for (const r of rows) {
      await tx.application.update({
        where: { id: r.applicationId },
        data: { committeeRank: r.rank, committeeBand: r.band, committeeScore: r.score, committeeAgreement: r.agreement }
      });
    }
    return true;
  });
  if (!closed) return { status: 409, body: { error: 'The exercise has already been closed' } };
  await audit(exercise.vacancyId, byName ? `Shortlisting committee closed by ${byName}` : 'Shortlisting committee closed', staffId, {
    ranking: rows.map((r) => ({
      applicationId: r.applicationId, rank: r.rank, band: r.band, score: r.score,
      ...(r.essentialPoints != null ? { essentialPoints: r.essentialPoints, desirablePoints: r.desirablePoints } : {})
    }))
  });
  await hiringManagers.notify(exercise.vacancyId, 'shortlistingComplete');
  // HR is told: a Principal HR Officer or Manager reviews the result and
  // sends it to the DHRA (sendToDhra). Never fails the close.
  const passed = rows.filter((r) => r.band === 'Passed').length;
  const vacancy = await vacancyModel.findById(exercise.vacancyId).catch(() => null);
  await approvalNotices.notifyApprovers('sendShortlist', {
    taskId: exercise.vacancyId,
    vacancyId: exercise.vacancyId,
    message: `The shortlisting committee for ${approvalNotices.vacancyName(vacancy)} has closed: ${passed} of ${rows.length} applicant(s) passed. `
      + 'Review the result and send the shortlist to the DHRA to present to EXCO.'
  });
  // The report is frozen and every member asked to sign it (17 Dec 2026).
  if (vacancy) {
    await signing.afterClose({
      kind: 'Shortlisting', sourceId: exercise.id, vacancyId: exercise.vacancyId,
      make: () => documents.shortlistingReport(exercise.vacancyId),
      people: new Map([...(exercise.members || []), ...(exercise.formerMembers || [])].map((m) => [`committee:${m.id}`, m])),
      email: (m) => emailMember(m, vacancy, exercise, 'signReport')
    });
  }
  broadcastDashboardEvent('ShortlistCommitteeUpdated', { vacancyId: exercise.vacancyId });
  return { status: 200 };
}

// POST close - HR closes the exercise (Senior HR Officer+); the chair or
// secretary can close it from their link too (shortlistPanelController.close).
async function close(req, res) {
  const exercise = await loadExercise(req, res, ['Moderation']);
  if (!exercise) return;
  const result = await closeExercise(req, exercise, { staffId: req.user.id });
  if (result.status !== 200) return res.status(result.status).json(result.body);
  return get(req, res);
}

// Who the committee passed and are still in the pool, in its order - the
// proposed interview shortlist (15 Dec 2026: no number chosen; EXCO strikes
// off anyone it doesn't want interviewed).
function passedInPool(vacancyId) {
  return prisma.application.findMany({
    where: { vacancyId, committeeBand: 'Passed', status: { in: ['UnderReview', 'ShortlistProposed'] } },
    select: { id: true, status: true, committeeRank: true, candidate: { select: { fullName: true } } },
    orderBy: [{ committeeRank: 'asc' }, { id: 'asc' }]
  });
}

// POST send-to-dhra - a Principal HR Officer or Manager has reviewed the
// committee's result and sends the shortlist (everyone it passed) to the
// DHRA to present to EXCO. Not an approval: the applications go to
// Shortlisted, waiting for EXCO (excoShortlistController.awaitingWhere), and
// candidates hear nothing until EXCO's decision is recorded. Sent again after
// EXCO sends it back (ReviseShortlist) - with anyone HR has rejected since
// left out.
async function sendToDhra(req, res) {
  const exercise = await loadExercise(req, res, ['Closed']);
  if (!exercise) return;
  const vacancy = await vacancyModel.findById(exercise.vacancyId);
  if (await model.countByStatus(vacancy.id, PAST_SHORTLIST)) {
    return res.status(409).json({ error: 'The shortlist has already been sent to the DHRA', code: 'ALREADY_SENT' });
  }
  const passed = await passedInPool(vacancy.id);
  if (!passed.length) {
    return res.status(422).json({
      error: 'Nobody the committee passed is still in the pool, so there is no shortlist to send. Close the vacancy and readvertise it.',
      code: 'NOBODY_PASSED'
    });
  }
  const ids = passed.map((a) => a.id);
  for (const id of ids) {
    try {
      await workflow.assertCanShortlist(id);
    } catch (err) {
      const { status, message } = classifyError(err, 422);
      if (status >= 500) return sendError(res, err, 422);
      return res.status(status).json({ error: `Application ${id}: ${message}` });
    }
  }
  const now = new Date();
  // Only those still where they were read - a rejection meanwhile refuses it.
  const sent = await prisma.$transaction(async (tx) => {
    for (const [i, a] of passed.entries()) {
      const moved = await tx.application.updateMany({
        where: { id: a.id, status: a.status },
        data: {
          rank: i + 1, listStatus: null, status: 'Shortlisted', rankVersion: { increment: 1 },
          shortlistProposedAt: now, shortlistProposedById: req.user.id, shortlistApprovedAt: now, shortlistApprovedById: req.user.id
        }
      });
      if (moved.count === 0) throw Object.assign(new Error('changed'), { code: 'CHANGED' });
    }
    return true;
  }).catch((err) => {
    if (err.code === 'CHANGED') return false;
    throw err;
  });
  if (!sent) return res.status(409).json({ error: 'The applicants changed while you were sending this - refresh and try again' });

  const actor = auditService.actorFrom(req);
  await auditService.record({
    entityType: 'Vacancy', entityId: vacancy.id, action: 'Interview shortlist sent to the DHRA for EXCO', actor,
    after: { candidates: ids.length }, fields: ['candidates'], details: { applicationIds: ids }
  });
  await auditService.recordMany(passed.map((a) => ({
    entityType: 'Application', entityId: a.id, action: 'On the interview shortlist sent to the DHRA for EXCO', actor,
    before: { status: a.status }, after: { status: 'Shortlisted' }, fields: ['status']
  })));
  await approvalNotices.notifyApprovers('presentShortlist', {
    taskId: vacancy.id,
    vacancyId: vacancy.id,
    excludeIds: [req.user.id],
    message: `${req.user.name || 'HR'} sent the shortlisting report for ${approvalNotices.vacancyName(vacancy)} to you to present to EXCO: `
      + `${ids.length} candidate(s) proposed for interview. HR records EXCO's decision with the final report and EXCO's minute.`
  });
  broadcastDashboardEvent('ApplicationUpdated', { vacancyId: vacancy.id });
  res.json({ sent: ids.length, applicationIds: ids });
}

// POST nomination/submit - HR sends the members to the DHRA.
async function submitNomination(req, res) {
  const exercise = await loadExercise(req, res, ['Setup']);
  if (!exercise) return;
  if (!['Draft', 'Returned'].includes(exercise.nominationStatus)) {
    return res.status(409).json({ error: exercise.nominationStatus === 'Approved' ? 'The DHRA has already approved this committee' : 'The nominations are already with the DHRA' });
  }
  if (ratersOf(exercise.members).length < committee.MIN_MEMBERS) return res.status(422).json({ error: `Nominate ${TOO_FEW_RATERS}` });
  if (exercise.members.filter((m) => m.isChair).length !== 1) return res.status(422).json({ error: 'Choose a chair' });
  const moved = await prisma.shortlistExercise.updateMany({
    where: { id: exercise.id, nominationStatus: exercise.nominationStatus },
    data: { nominationStatus: 'Submitted', nominationSubmittedAt: new Date(), nominationSubmittedById: req.user.id, nominationReturnReason: null, nominationDecidedAt: null, nominationDecidedById: null }
  });
  if (moved.count === 0) return res.status(409).json({ error: 'The nomination changed meanwhile - reload and try again' });
  const vacancy = await vacancyModel.findById(exercise.vacancyId);
  await audit(exercise.vacancyId, 'Committee nomination submitted to the DHRA', req.user.id, { members: exercise.members.map((m) => ({ name: m.name, email: m.email, isChair: m.isChair, isSecretary: m.isSecretary })) });
  // The DHRA (Directors, and anyone acting for one) - never the submitter.
  await approvalNotices.notifyApprovers('committee', {
    taskId: exercise.id,
    vacancyId: exercise.vacancyId,
    excludeIds: [req.user.id],
    message: `${req.user.name || 'HR'} submitted the shortlisting committee for ${vacancy.jobRef} ${vacancy.title} (${exercise.members.length} members) for your approval.`
  });
  broadcastDashboardEvent('ShortlistCommitteeUpdated', { vacancyId: exercise.vacancyId });
  return get(req, res);
}

async function decideNomination(req, res, outcome) {
  const exercise = await loadExercise(req, res, ['Setup']);
  if (!exercise) return;
  if (exercise.nominationStatus !== 'Submitted') return res.status(409).json({ error: 'There is no nomination waiting for approval' });
  if (exercise.nominationSubmittedById === req.user.id) {
    return res.status(403).json({ error: 'You submitted this nomination - another Director must decide it', code: 'SELF_APPROVAL' });
  }
  // Deciding with the submitter's own authority, under their delegation, is
  // the submitter deciding it.
  if (req.actingAsDelegateFor && exercise.nominationSubmittedById === req.actingAsDelegateFor) {
    return res.status(403).json({ error: 'You are acting under a delegation from the Director who submitted this nomination - another Director must decide it', code: 'SELF_APPROVAL' });
  }
  const reason = typeof req.body.reason === 'string' ? req.body.reason.trim().slice(0, 2000) : '';
  if (outcome === 'Returned' && reason.length < 10) return res.status(400).json({ error: 'Say why the nomination is returned (10 characters or more)' });
  if (outcome === 'Approved') {
    if (ratersOf(exercise.members).length < committee.MIN_MEMBERS) return res.status(422).json({ error: `The committee needs ${TOO_FEW_RATERS}` });
    if (exercise.members.filter((m) => m.isChair).length !== 1) return res.status(422).json({ error: 'Choose a chair' });
  }
  const moved = await prisma.shortlistExercise.updateMany({
    where: { id: exercise.id, nominationStatus: 'Submitted' },
    data: { nominationStatus: outcome, nominationDecidedAt: new Date(), nominationDecidedById: req.user.id, nominationReturnReason: outcome === 'Returned' ? reason : null }
  });
  if (moved.count === 0) return res.status(409).json({ error: 'Someone else has already decided this nomination' });
  const vacancy = await vacancyModel.findById(exercise.vacancyId);
  await audit(exercise.vacancyId, outcome === 'Approved' ? 'Committee nomination approved by the DHRA' : 'Committee nomination returned by the DHRA', req.user.id, {
    reason: reason || undefined, actingAsId: req.actingAsDelegateFor || null,
    members: exercise.members.map((m) => ({ name: m.name, email: m.email, isChair: m.isChair, isSecretary: m.isSecretary }))
  });
  // The chair and the secretary get their links now: the secretary locks the
  // sheet, the chair opens rating (UAT, 14 Dec 2026).
  if (outcome === 'Approved') {
    for (const m of exercise.members.filter((x) => setupAccess({ ...exercise, nominationStatus: 'Approved' }, x))) {
      await emailMember(m, vacancy, exercise, 'setup');
    }
  }
  if (exercise.nominationSubmittedById) {
    await notify(exercise.nominationSubmittedById, 'CommitteeNominationDecided', exercise.id, outcome === 'Approved'
      ? `The DHRA approved the shortlisting committee for ${vacancy.jobRef} ${vacancy.title}. The secretary now locks the assessment sheet, and the chair (or you) opens rating once the application deadline has passed.`
      : `The DHRA returned the shortlisting committee for ${vacancy.jobRef} ${vacancy.title}: ${reason}`).catch(() => {});
  }
  broadcastDashboardEvent('ShortlistCommitteeUpdated', { vacancyId: exercise.vacancyId });
  return get(req, res);
}

const approveNomination = (req, res) => decideNomination(req, res, 'Approved');
const returnNomination = (req, res) => decideNomination(req, res, 'Returned');

// GET nominations/pending - every committee waiting for the DHRA (the
// Approvals Center), leaving out vacancies the requester applied for.
async function pendingNominations(req, res) {
  const excluded = await conflictOfInterest.conflictedVacancyIds(req);
  const rows = await prisma.shortlistExercise.findMany({
    where: { nominationStatus: 'Submitted', ...(excluded.length ? { vacancyId: { notIn: excluded } } : {}) },
    include: {
      vacancy: { select: { id: true, jobRef: true, title: true, department: { select: { name: true } } } },
      members: { select: { id: true, name: true, email: true, isChair: true, isSecretary: true, externalReason: true }, orderBy: [{ isChair: 'desc' }, { id: 'asc' }] }
    },
    orderBy: { nominationSubmittedAt: 'asc' }
  });
  const submitters = await prisma.staffUser.findMany({ where: { id: { in: rows.map((r) => r.nominationSubmittedById).filter(Boolean) } }, select: { id: true, name: true } });
  res.json(rows.map((r) => ({
    exerciseId: r.id, vacancy: r.vacancy, members: r.members, submittedAt: r.nominationSubmittedAt,
    submittedBy: submitters.find((p) => p.id === r.nominationSubmittedById) || null
  })));
}

module.exports = {
  submitNomination, approveNomination, returnNomination, pendingNominations,
  get, create, update, addMember, updateMember, removeMember, reissueLink, openRating, addAssignment,
  lockSheet, setSheetLock, sheetChanges, sheetEditor, setupAccess, openRatingFor, startModerationFor,
  startModeration, close, closeExercise, sendToDhra, setActingChair, computeRanking, PAST_SHORTLIST, linkFor, emailMember
};
