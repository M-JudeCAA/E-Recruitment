const model = require('../models/shortlistCommitteeModel');
const committee = require('../services/shortlistCommitteeService');
const {
  computeRanking, closeExercise, sheetChanges, sheetEditor, setSheetLock, setupAccess, openRatingFor, startModerationFor, emailMember
} = require('./shortlistCommitteeController');
const prisma = require('../config/db');
const signing = require('../services/reportSigningService');
const { sendError } = require('../utils/errorResponse');
const { sendUploadedFile, sendPreview, downloadOptions } = require('./fileController');
const accessLog = require('../services/accessLogService');
const { broadcastDashboardEvent } = require('../realtime/dashboardSocket');
const vacancyModel = require('../models/vacancyModel');
const { toPublicVacancy } = require('../utils/publicVacancy');
const verification = require('../services/committeeVerificationService');
const { sendMail } = require('../utils/mailer');
const { escapeHtml, formatDay, localDay } = require('../utils/interviewFormat');
const showDate = (d) => formatDay(localDay(d));
const { verifyIdToken, EntraAuthError } = require('../services/entraAuthService');
const { internalFrontendUrl } = require('../config/frontendUrl');

// Public - a shortlisting committee member's private link (no account, no
// JWT; committee members are never HR staff). A member sees only the
// applicants assigned to them and only their own ratings - blind to the
// rest of the committee - and can change them until they submit. At
// moderation the chair's link also shows the disputed items, with every
// rater's view, to rule on - except for an applicant the chair stood down
// from, whose items go to the acting chair HR names for them. Documents open through this link only for the
// member's own applicants.
//
// The secretary rates nobody (UAT, 14 Dec 2026): their link shows how
// rating stands and, at moderation, the disputed items and scores. The chair
// or the secretary closes the exercise from their link once every dispute is
// settled (close).
//
// Before rating (UAT, 14 Dec 2026): once the DHRA approves the committee the
// chair's and secretary's links work. The secretary - the chair when there
// is none - edits the assessment sheet and locks it; the chair opens rating
// and, after it, starts the joint review. HR can do each of these too.

function parseJsonList(text) {
  try {
    const value = JSON.parse(text || '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

// verified: false for the sign-in calls themselves (request a code, check it).
async function loadMember(req, res, { verified = true, forSigning = false } = {}) {
  const member = await model.findMemberByToken(req.params.token);
  if (!member) { res.status(410).json({ error: 'This link is no longer valid - ask HR for the current one' }); return null; }
  // Who is acting through the link, for the audit and activity logs.
  req.committeeMember = { id: member.id, name: member.name, email: member.email };
  const { status } = member.exercise;
  // Handed over (17 Dec 2026): nothing more to do here - after the close the
  // link still opens the report, when their submitted ratings count.
  if (member.replacedAt && status !== 'Closed') { res.status(410).json({ error: `You handed over your place on this committee on ${showDate(member.replacedAt)}. Thank you.`, code: 'SEAT_HANDED_OVER' }); return null; }
  if (status === 'Setup' && !setupAccess(member.exercise, member)) { res.status(410).json({ error: 'Rating has not opened yet - HR will let you know' }); return null; }
  if (status === 'Closed') {
    // Closed: the link opens only the report, for the members who sign it
    // (17 Dec 2026) - and the sign-in that gets them there.
    req.signingReport = forSigning || !verified ? await signing.openForSigning('Shortlisting', member.exercise.id, `committee:${member.id}`) : null;
    if (!req.signingReport) { res.status(410).json({ error: 'This shortlisting exercise has closed. Thank you.' }); return null; }
  } else if (member.exercise.accessExpiresAt && new Date(member.exercise.accessExpiresAt) <= new Date()) {
    res.status(410).json({ error: 'Access to this shortlisting exercise has ended. Please contact HR if you still need it.' }); return null;
  }
  // The second step: the link opens nothing until the member has entered a
  // code emailed to them, in this browser (committeeVerificationService).
  if (verified && !verification.isVerified(req, member)) {
    const method = verification.methodFor(member);
    res.status(401).json({
      error: method === 'microsoft' ? 'Sign in with your UCAA Microsoft account to open this page' : 'Enter the code we email you to open this page',
      code: 'VERIFICATION_REQUIRED',
      method,
      // Microsoft sign-in works on Internal Careers (its redirect address is
      // registered there) - the page moves there if opened elsewhere.
      signInUrl: method === 'microsoft' ? `${internalFrontendUrl}/shortlist-panel/${member.token}` : null,
      name: member.name,
      email: verification.maskEmail(member.email),
      vacancy: { jobRef: member.exercise.vacancy?.jobRef, title: member.exercise.vacancy?.title },
      codeSent: Boolean(member.codeSentAt && member.codeExpiresAt && new Date(member.codeExpiresAt) > new Date())
    });
    return null;
  }
  return member;
}

// POST code - emails the member a one-time code (at most one a minute).
async function sendCode(req, res) {
  const member = await loadMember(req, res, { verified: false });
  if (!member) return;
  if (verification.methodFor(member) === 'microsoft') {
    return res.status(400).json({ error: 'Sign in with your UCAA Microsoft account instead', code: 'USE_MICROSOFT' });
  }
  const wait = verification.resendWait(member);
  if (wait > 0) return res.status(429).json({ error: `A code was sent a moment ago - you can ask for another in ${wait} seconds`, code: 'CODE_RECENTLY_SENT', retryAfter: wait });
  const { code, data } = verification.issueCode(member);
  await model.updateMember(member.id, data);
  const vacancy = member.exercise.vacancy || {};
  const sent = await sendMail({
    from: 'public',
    to: member.email,
    subject: 'Your sign-in code for the shortlisting committee',
    html: `<p>Dear ${escapeHtml(member.name)},</p>
<p>Your code to open the shortlisting committee page for <strong>${escapeHtml(vacancy.jobRef || '')} ${escapeHtml(vacancy.title || '')}</strong> is:</p>
<p style="font-size:28px;font-weight:700;letter-spacing:6px;margin:12px 0">${code}</p>
<p>It works for ${verification.CODE_MINUTES === 1 ? '1 minute' : `${verification.CODE_MINUTES} minutes`}, so enter it straight away. If you didn't ask for it, ignore this email - nobody can open the page without it - and let HR know.</p>
<p>UCAA Human Resources</p>`
  }).catch(() => null);
  if (!sent) return res.status(502).json({ error: 'We could not send the code just now - please try again in a minute, or contact HR', code: 'CODE_NOT_SENT' });
  res.json({ message: `We have emailed a code to ${verification.maskEmail(member.email)}.`, email: verification.maskEmail(member.email), minutes: verification.CODE_MINUTES });
}

// POST entra { idToken } - a member with a UCAA address signs in with their
// Microsoft account (the candidate app registration, as on Internal
// Careers). It must be the account of the address HR invited.
async function signInWithMicrosoft(req, res) {
  const member = await loadMember(req, res, { verified: false });
  if (!member) return;
  if (verification.methodFor(member) !== 'microsoft') {
    return res.status(400).json({ error: 'This link signs in with an emailed code', code: 'USE_CODE' });
  }
  let identity;
  try {
    identity = await verifyIdToken(req.body?.idToken, 'candidate');
  } catch (err) {
    if (err instanceof EntraAuthError) return res.status(err.status).json({ error: err.message });
    throw err;
  }
  if (identity.email !== String(member.email).trim().toLowerCase()) {
    return res.status(403).json({
      error: `This link is for ${verification.maskEmail(member.email)} - sign in with that Microsoft account (you signed in as ${identity.email})`,
      code: 'WRONG_ACCOUNT'
    });
  }
  await model.updateMember(member.id, { verifiedAt: new Date() });
  verification.setSession(req, res, member);
  res.json({ message: 'Signed in.' });
}

// POST verify { code } - a correct code opens the link in this browser.
async function verify(req, res) {
  const member = await loadMember(req, res, { verified: false });
  if (!member) return;
  if (verification.methodFor(member) === 'microsoft') {
    return res.status(400).json({ error: 'Sign in with your UCAA Microsoft account instead', code: 'USE_MICROSOFT' });
  }
  const result = verification.checkCode(member, req.body?.code);
  if (!result.ok) {
    if (result.reason === 'wrong') {
      await model.updateMember(member.id, { codeAttempts: { increment: 1 } });
      return res.status(400).json({
        error: result.attemptsLeft > 0 ? `That code is not right - ${result.attemptsLeft} attempt${result.attemptsLeft === 1 ? '' : 's'} left` : 'That code is not right. Ask for a new code.',
        code: 'CODE_WRONG', attemptsLeft: result.attemptsLeft
      });
    }
    const message = { none: 'Ask for a code first', expired: 'That code has expired - ask for a new one', locked: 'Too many wrong attempts - ask for a new code' }[result.reason];
    return res.status(400).json({ error: message, code: `CODE_${result.reason.toUpperCase()}` });
  }
  await model.updateMember(member.id, { codeHash: null, codeExpiresAt: null, codeAttempts: 0, verifiedAt: new Date() });
  verification.setSession(req, res, member);
  res.json({ message: 'Signed in.' });
}

// DELETE session - signs this browser out of the link.
async function signOut(req, res) {
  const member = await loadMember(req, res, { verified: false });
  if (!member) return;
  verification.clearSession(req, res, member);
  res.json({ message: 'Signed out.' });
}

// Every criterion rated on the exercise's scale - a "Partly met" left from
// before scoring 2 is not a rating, so the member is asked to choose again.
function completeFor(criteria, assignment, scoring = committee.SCORING) {
  return Boolean(assignment.conflictAt)
    || criteria.every((c) => assignment.ratings.some((r) => r.criterionId === c.id && committee.validRating(c, r.value, scoring)));
}

const scoringOf = (exercise) => exercise.scoring || committee.SCORING;

// GET - the member's list and where they stand.
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * What is waiting for this member (16 Dec 2026) - shown at the top of their
 * link ("What needs you") and in their daily reminder email
 * (scripts/sendCommitteeReminders.js). Each: { key, text, tab } - tab is the
 * page tab it is done on ('applicants' | 'disputes'), or null for the steps
 * box. Pure, from what view() and the reminder job both load:
 * assignments (the member's), disputes (disputesFor, at the joint review),
 * raters ({ assigned, submitted } per member who rates, during rating),
 * stillDisputed (applicants still Disputed, at the joint review).
 */
function pendingFor(exercise, member, { assignments = [], disputes = [], raters = [], stillDisputed = 0 } = {}) {
  const out = [];
  const scoring = scoringOf(exercise);
  if (exercise.status === 'Rating') {
    const mine = assignments.filter((a) => !a.conflictAt);
    if (mine.length && !member.submittedAt) {
      const left = mine.filter((a) => !completeFor(exercise.criteria, a, scoring)).length;
      out.push({
        key: 'rate', tab: 'applicants',
        text: left ? `Rate ${plural(left, 'applicant')} still to finish, then submit your ratings.` : 'Every applicant is rated - submit your ratings.'
      });
    }
    if (member.isChair && raters.length && raters.every((r) => r.submitted)) {
      out.push({ key: 'startReview', tab: null, text: 'Every member has submitted - close rating and start the joint review.' });
    }
    return out;
  }
  if (exercise.status !== 'Moderation') return out;
  const phase = reviewPhase(exercise);
  const items = disputes.flatMap((d) => d.items.map((i) => ({ ...i, d })));
  const split = items.filter((i) => !i.decision && !i.agreed);
  if (phase === 'discussion') {
    const mineToReview = split.filter((i) => i.canRevise).length;
    if (mineToReview) {
      out.push({
        key: 'review', tab: 'disputes',
        text: `Review ${plural(mineToReview, 'disputed item')} with the committee - change your vote, giving your reason, if the discussion has changed your mind, before ${member.isChair ? 'you end' : 'the chair ends'} the discussion.`
      });
    }
    if (member.isChair && scoring >= 2 && split.length) {
      out.push({ key: 'endDiscussion', tab: 'disputes', text: `${plural(split.length, 'item')} still split. When the committee has discussed them, end the discussion and rule on what is still split.` });
    }
  } else {
    const toRule = split.filter((i) => i.d.canRule).length;
    if (toRule) out.push({ key: 'rule', tab: 'disputes', text: `Rule on ${plural(toRule, 'item')} still split, giving the committee's reason.` });
  }
  if ((member.isChair || member.isSecretary) && stillDisputed === 0) {
    out.push({ key: 'close', tab: null, text: 'Every disputed item is settled - close the exercise.' });
  }
  return out;
}

async function view(req, res) {
  const member = await loadMember(req, res, { forSigning: true });
  if (!member) return;
  if (req.signingReport) {
    return res.json(signing.closedView({ name: member.name, vacancy: member.exercise.vacancy, report: req.signingReport, key: `committee:${member.id}` }));
  }
  const { exercise } = member;
  const assignments = await model.findMemberAssignments(member.id);
  const body = {
    name: member.name,
    isChair: member.isChair,
    isSecretary: member.isSecretary,
    stage: exercise.status,
    vacancy: exercise.vacancy,
    ratingDeadline: exercise.ratingDeadline,
    moderationDeadline: exercise.moderationDeadline,
    submittedAt: member.submittedAt,
    criteria: exercise.criteria,
    scoring: scoringOf(exercise),
    // What each criterion is worth (scoring 2), shown beside it.
    points: scoringOf(exercise) >= 2 ? committee.sheetPoints(exercise.criteria).points : null,
    passMark: scoringOf(exercise) >= 2 ? committee.PASS_MARK : null,
    applicants: assignments.map((a) => ({
      applicationId: a.applicationId,
      candidateName: a.application.candidate.fullName,
      calibration: a.calibration,
      conflict: Boolean(a.conflictAt),
      rated: a.ratings.length,
      complete: completeFor(exercise.criteria, a, scoringOf(exercise))
    }))
  };
  // Every member follows the moderation (UAT, 3 Dec 2026: their link
  // stays useful after they submit); only the chair or an acting chair rules.
  // Before rating: the sheet, for the secretary to lock and the chair to open.
  if (exercise.status === 'Setup') {
    const vacancy = await vacancyModel.findById(exercise.vacancyId);
    const deadlineAhead = Boolean(vacancy?.deadline && new Date(vacancy.deadline) > new Date());
    body.rates = !member.isSecretary;
    body.setup = {
      sheetLockedAt: exercise.sheetLockedAt, sheetLockedBy: exercise.sheetLockedBy,
      ratersPerApplicant: exercise.ratersPerApplicant, calibrationCount: exercise.calibrationCount,
      applicationDeadline: vacancy?.deadline || null,
      canEditSheet: sheetEditor(member, exercise),
      canOpen: member.isChair,
      openProblems: [
        !exercise.sheetLockedAt && (sheetEditor(member, exercise) ? 'Lock the assessment sheet first.' : 'The secretary has not locked the assessment sheet yet.'),
        deadlineAhead && 'Rating opens once the application deadline has passed.'
      ].filter(Boolean)
    };
    return res.json(body);
  }
  const ranking = exercise.status === 'Moderation' || member.isSecretary || member.isChair ? await computeRanking(exercise) : null;
  if (exercise.status === 'Moderation') body.disputes = await disputesFor(exercise, member, ranking);
  // The secretary rates nobody: how the committee's rating stands instead.
  body.rates = !member.isSecretary || assignments.length > 0;
  if (member.isSecretary || member.isChair) {
    const given = new Set(ranking.assignments.map((a) => a.memberId));
    body.progress = exercise.members.filter((m) => given.has(m.id)).map((m) => ({
      name: m.name, isChair: m.isChair, submitted: Boolean(m.submittedAt),
      assigned: ranking.assignments.filter((a) => a.memberId === m.id).length
    }));
  }
  // The chair closes rating and starts the joint review.
  if (member.isChair && exercise.status === 'Rating') {
    body.moderation = { allowed: true, pending: (body.progress || []).filter((p) => p.assigned > 0 && !p.submitted).map((p) => p.name) };
  }
  // The joint review's phase, and whether this member ends the discussion
  // (the chair) or may reopen it (the chair, while rulings are being made).
  if (exercise.status === 'Moderation') {
    const phase = reviewPhase(exercise);
    const stillSplit = (body.disputes || []).reduce((n, d) => n + d.items.filter((i) => !i.decision && !i.agreed).length, 0);
    body.review = {
      phase,
      rulingStartedAt: exercise.rulingStartedAt, rulingStartedBy: exercise.rulingStartedBy,
      stillSplit,
      canEndDiscussion: member.isChair && phase === 'discussion' && scoringOf(exercise) >= 2,
      canReopenDiscussion: member.isChair && phase === 'rulings' && scoringOf(exercise) >= 2
    };
  }
  // Who may close it from here, and what still stands in the way.
  if ((member.isSecretary || member.isChair) && exercise.status === 'Moderation') {
    const disputed = ranking.rows.filter((r) => r.band === 'Disputed').map((r) => r.candidateName);
    body.close = { allowed: true, disputed };
  }
  // What is waiting for them, and the joint review's latest news (16 Dec 2026).
  body.pending = pendingFor(exercise, member, {
    assignments,
    disputes: body.disputes || [],
    raters: (body.progress || []).filter((p) => p.assigned > 0),
    stillDisputed: ranking ? ranking.rows.filter((r) => r.band === 'Disputed').length : 0
  });
  if (exercise.status === 'Moderation') {
    const withdrawn = Array.isArray(exercise.withdrawnRulings) ? exercise.withdrawnRulings : [];
    const last = withdrawn[withdrawn.length - 1];
    body.review.lastWithdrawal = last ? { by: last.withdrawnBy, at: last.withdrawnAt, reason: last.withdrawnReason } : null;
  }
  res.json(body);
}

// The moderation list for this member: every applicant with an essential
// criterion the committee couldn't settle (and the rulings so far), with
// each member's rating on it. Every member sees them, except applicants a
// member (not the chair) stood down from. canRule says whether this member
// rules on that applicant: the chair, or the acting chair HR named;
// `role` says which ('chair' | 'acting' | 'member').
// The joint review's phase (16 Dec 2026): 'discussion' - members, the chair
// included, may change their votes and nobody rules - until the chair ends
// it, then 'rulings' on what is still split. Scoring 1 has no vote changes,
// so the chair rules from the start.
function reviewPhase(exercise) {
  if (scoringOf(exercise) < 2) return 'rulings';
  return exercise.rulingStartedAt ? 'rulings' : 'discussion';
}

async function disputesFor(exercise, member, ranking) {
  const { rows } = ranking || await computeRanking(exercise);
  const phase = reviewPhase(exercise);
  const withdrawn = Array.isArray(exercise.withdrawnRulings) ? exercise.withdrawnRulings : [];
  const changes = scoringOf(exercise) >= 2 ? (await model.findRatingChanges(exercise.id)) || [] : [];
  const essential = exercise.criteria.filter((c) => c.kind === 'Essential');
  const changed = (r, criterionId) => changes.some((h) => h.assignment.applicationId === r.applicationId && h.criterionId === criterionId);
  // An item stays on the list once settled - by the chair, or by members
  // changing their votes at the review - so its history stays in view.
  const onList = (r, c) => r.disputed.includes(c.id) || r.criteria.find((x) => x.id === c.id)?.decidedByChair || changed(r, c.id);
  return rows
    .filter((r) => essential.some((c) => onList(r, c)))
    .filter((r) => member.isChair || !r.raters.some((x) => x.memberId === member.id && x.conflict))
    .map((r) => ({
      applicationId: r.applicationId,
      role: r.actingChair?.memberId === member.id ? 'acting' : member.isChair ? 'chair' : 'member',
      candidateName: r.candidateName,
      chairConflicted: r.chairConflicted,
      actingChair: r.actingChair ? r.actingChair.name : null,
      canRule: r.actingChair?.memberId === member.id || (member.isChair && !r.chairConflicted),
      items: essential
        .filter((c) => onList(r, c))
        .map((c) => {
          const decision = (exercise.decisions || []).find((d) => d.applicationId === r.applicationId && d.criterionId === c.id);
          const mine = r.raters.find((x) => x.memberId === member.id && x.submitted && !x.conflict);
          return {
            criterionId: c.id,
            label: c.label,
            // Scoring 2: the member's own counted vote, which they may change
            // (with a reason) until the item is settled.
            myVote: mine ? mine.ratings[c.id]?.value ?? null : null,
            // ... only while the discussion is open.
            canRevise: phase === 'discussion' && Boolean(mine) && !decision && r.disputed.includes(c.id),
            history: changes.filter((h) => h.assignment.applicationId === r.applicationId && h.criterionId === c.id)
              .map((h) => ({ name: h.memberName, from: h.fromValue, to: h.toValue, reason: h.reason, at: h.changedAt })),
            decision: decision ? { outcome: decision.outcome, reason: decision.reason, by: decision.decidedByName, at: decision.decidedAt } : null,
            withdrawn: withdrawn.filter((w) => w.applicationId === r.applicationId && w.criterionId === c.id),
            // Agreed by the members at the review (their votes now all the same).
            agreed: !decision && !r.disputed.includes(c.id) ? r.criteria.find((x) => x.id === c.id)?.outcome || null : null,
            ratings: r.raters.filter((x) => x.submitted && !x.conflict).map((x) => ({
              name: x.name, value: x.ratings[c.id]?.value ?? null, comment: x.ratings[c.id]?.comment || null
            }))
          };
        })
    }));
}

async function loadAssignment(req, res, member) {
  const applicationId = Number(req.params.applicationId);
  const assignment = Number.isInteger(applicationId) ? await model.findAssignment(member.id, applicationId) : null;
  if (!assignment) { res.status(404).json({ error: 'That applicant is not on your list' }); return null; }
  return assignment;
}

// GET one applicant - what they're being assessed on, with the automated
// checks and their own answers alongside each criterion as a reference.
async function applicant(req, res) {
  const member = await loadMember(req, res);
  if (!member) return;
  const assignment = await loadAssignment(req, res, member);
  if (!assignment) return;
  const app = await model.findApplicantForPanel(assignment.applicationId);
  const checks = Object.fromEntries(parseJsonList(app.essentialCriteriaResults).map((c) => [c.key, c]));
  const answers = Object.fromEntries((app.desirableResponses || []).map((r) => [r.id, r]));
  const fileUrl = (url) => (url ? `/api/shortlist-panel/${req.params.token}/files/${url.split('/').pop()}` : null);
  await accessLog.record(req, {
    action: 'Viewed an applicant (shortlisting committee)', vacancyId: app.vacancyId, applicationId: app.id,
    candidateIds: [app.candidateId], committeeMember: member
  });

  res.json({
    applicationId: app.id,
    candidate: app.candidate,
    whyThisRole: app.whyThisRole,
    eligibilityAnswers: app.disqualifyingResponses || [],
    documents: app.documents.map((d) => ({ ...d, fileUrl: fileUrl(d.fileUrl) })),
    coverLetterUrl: fileUrl(app.coverLetterUrl),
    criteria: member.exercise.criteria.map((c) => ({
      ...c,
      reference: c.autoKey && checks[c.autoKey]
        ? { source: 'System check', met: checks[c.autoKey].met, detail: checks[c.autoKey].detail }
        : c.question && answers[c.question]
          ? { source: 'Candidate\'s answer', detail: typeof answers[c.question].answer === 'boolean' ? (answers[c.question].answer ? 'Yes' : 'No') : String(answers[c.question].answer) }
          : null
    })),
    conflict: assignment.conflictAt ? { reason: assignment.conflictReason } : null,
    // A leftover "Partly met" (scoring 1) is shown as not rated yet.
    ratings: Object.fromEntries(assignment.ratings
      .filter((r) => { const c = member.exercise.criteria.find((x) => x.id === r.criterionId); return !c || committee.validRating(c, r.value, scoringOf(member.exercise)); })
      .map((r) => [r.criterionId, { value: r.value, comment: r.comment }])),
    scoring: scoringOf(member.exercise),
    editable: member.exercise.status === 'Rating' && !member.submittedAt && !assignment.conflictAt
  });
}

function assertRatingOpen(member, res) {
  if (member.exercise.status !== 'Rating') { res.status(422).json({ error: 'Rating has closed' }); return false; }
  if (member.submittedAt) { res.status(422).json({ error: 'You have submitted your ratings - they can no longer be changed' }); return false; }
  return true;
}

// PUT ratings - saves the member's ratings of one applicant. Partial saves
// are fine; a "Not met" on an essential criterion needs a comment saying why.
async function saveRatings(req, res) {
  const member = await loadMember(req, res);
  if (!member || !assertRatingOpen(member, res)) return;
  const assignment = await loadAssignment(req, res, member);
  if (!assignment) return;
  if (assignment.conflictAt) return res.status(422).json({ error: 'You declared a conflict of interest for this applicant' });
  const byId = new Map(member.exercise.criteria.map((c) => [c.id, c]));
  const input = Array.isArray(req.body.ratings) ? req.body.ratings : [];
  const rows = [];
  for (const r of input) {
    const criterion = byId.get(r?.criterionId);
    if (!criterion) return res.status(400).json({ error: 'Unknown criterion' });
    const value = Number(r.value);
    const scoring = scoringOf(member.exercise);
    if (!committee.validRating(criterion, value, scoring)) {
      const scale = criterion.kind === 'Essential'
        ? (scoring === 1 ? 'choose Met, Partly met or Not met' : 'choose Met or Not met')
        : (scoring === 1 ? 'rate it 1 to 5' : 'rate it 0 (not held) to 5');
      return res.status(400).json({ error: `"${criterion.label}": ${scale}` });
    }
    const comment = typeof r.comment === 'string' ? r.comment.trim().slice(0, 2000) || null : null;
    if (criterion.kind === 'Essential' && value === committee.NOT_MET && !comment) {
      return res.status(400).json({ error: `"${criterion.label}": say briefly why it is not met` });
    }
    rows.push({ criterionId: criterion.id, value, comment });
  }
  if (rows.length === 0) return res.status(400).json({ error: 'Nothing to save' });
  await model.saveRatings(assignment.id, rows);
  res.json({ saved: rows.length });
}

// POST conflict - the member stands down for this applicant; their ratings
// of them are cleared.
async function declareConflict(req, res) {
  const member = await loadMember(req, res);
  if (!member || !assertRatingOpen(member, res)) return;
  const assignment = await loadAssignment(req, res, member);
  if (!assignment) return;
  const reason = typeof req.body.reason === 'string' ? req.body.reason.trim().slice(0, 1000) : '';
  if (reason.length < 3) return res.status(400).json({ error: 'Please say briefly why' });
  await model.declareConflict(assignment.id, reason, new Date());
  broadcastDashboardEvent('ShortlistCommitteeUpdated', { vacancyId: member.exercise.vacancyId });
  res.json({ message: 'Recorded. You won\'t rate this applicant.' });
}

// POST submit - final. Every assigned applicant must be fully rated (or
// stood down from).
async function submit(req, res) {
  const member = await loadMember(req, res);
  if (!member || !assertRatingOpen(member, res)) return;
  const assignments = await model.findMemberAssignments(member.id);
  if (member.isSecretary && assignments.length === 0) return res.status(403).json({ error: 'The secretary doesn\'t rate applicants', code: 'SECRETARY_DOES_NOT_RATE' });
  const incomplete = assignments.filter((a) => !completeFor(member.exercise.criteria, a, scoringOf(member.exercise)));
  if (incomplete.length) {
    return res.status(422).json({ error: `${incomplete.length} applicant(s) still need every criterion rated`, incomplete: incomplete.map((a) => a.applicationId) });
  }
  const result = await model.markSubmitted(member.id, new Date());
  if (result.count === 0) return res.status(409).json({ error: 'You have already submitted' });
  broadcastDashboardEvent('ShortlistCommitteeUpdated', { vacancyId: member.exercise.vacancyId });
  res.json({ message: 'Your ratings have been submitted. Thank you.' });
}

// PUT decision - the chair's ruling on one disputed essential criterion.
async function decide(req, res) {
  const member = await loadMember(req, res);
  if (!member) return;
  if (member.exercise.status !== 'Moderation') return res.status(422).json({ error: 'Rulings are made at moderation' });
  // Rulings only once the chair has ended the discussion (16 Dec 2026).
  if (reviewPhase(member.exercise) === 'discussion') {
    return res.status(409).json({ error: 'The committee is still discussing - end the discussion before ruling on what is still split', code: 'DISCUSSION_OPEN' });
  }
  const applicationId = Number(req.body.applicationId);
  const criterion = member.exercise.criteria.find((c) => c.id === req.body.criterionId);
  if (!criterion || criterion.kind !== 'Essential') return res.status(400).json({ error: 'Choose an essential criterion' });
  if (!['Met', 'NotMet'].includes(req.body.outcome)) return res.status(400).json({ error: 'Rule it Met or Not met' });
  const reason = typeof req.body.reason === 'string' ? req.body.reason.trim().slice(0, 2000) : '';
  if (reason.length < 3) return res.status(400).json({ error: 'Record the committee\'s reason' });

  const disputes = await disputesFor(member.exercise, member);
  const entry = disputes.find((d) => d.applicationId === applicationId);
  if (!entry) return res.status(403).json({ error: 'Only the chair, or the acting chair HR named for this applicant, can rule on it' });
  const item = entry.items.find((i) => i.criterionId === criterion.id);
  if (!item) {
    return res.status(422).json({ error: 'That item is not in dispute' });
  }
  if (!entry.canRule) {
    return res.status(403).json({ error: entry.actingChair
      ? `${entry.actingChair} is ruling on this applicant in your place`
      : 'You declared a conflict of interest for this applicant - HR will name an acting chair for it' });
  }
  // A ruling is changed only by withdrawing it (kept on record) first.
  if (item.decision) return res.status(409).json({ error: 'This item has already been ruled on - withdraw that ruling first to change it', code: 'ALREADY_RULED' });
  if (item.agreed) return res.status(422).json({ error: 'The committee agreed on this item at the review - there is nothing to rule on' });
  await model.upsertDecision(member.exercise.id, applicationId, criterion.id, {
    outcome: req.body.outcome, reason, decidedByMemberId: member.id, decidedByName: member.name
  });
  broadcastDashboardEvent('ShortlistCommitteeUpdated', { vacancyId: member.exercise.vacancyId });
  await tellIfAllSettled(member.exercise, member);
  res.json({ message: 'Ruling recorded.' });
}

// Once nothing is left in dispute, whoever closes the exercise - the
// secretary and the chair - is told, except the member who just settled it.
async function tellIfAllSettled(exercise, byMember) {
  try {
    const fresh = await model.findExerciseByVacancy(exercise.vacancyId);
    const { rows } = await computeRanking(fresh);
    if (rows.some((r) => r.band === 'Disputed')) return;
    const vacancy = await vacancyModel.findById(exercise.vacancyId);
    for (const m of fresh.members.filter((x) => (x.isSecretary || x.isChair) && x.id !== byMember.id)) {
      await emailMember(m, vacancy, fresh, 'allSettled');
    }
  } catch (err) {
    console.error('Telling the committee nothing is left in dispute failed:', err.message);
  }
}

// The members told about a change of phase: everyone but the chair, who made it.
const othersThanChair = (exercise) => exercise.members.filter((m) => !m.isChair);

// POST rulings/start - the chair ends the discussion (16 Dec 2026): votes
// can no longer change, and the chair (and any acting chair) rules on what is
// still split. Every other member is emailed.
async function endDiscussion(req, res) {
  const member = await loadMember(req, res);
  if (!member) return;
  const { exercise } = member;
  if (exercise.status !== 'Moderation') return res.status(422).json({ error: 'The discussion is part of the joint review, once rating has closed' });
  if (!member.isChair) return res.status(403).json({ error: 'Only the chair ends the discussion' });
  if (reviewPhase(exercise) !== 'discussion') return res.status(409).json({ error: 'The discussion has already ended', code: 'DISCUSSION_ENDED' });
  const disputes = await disputesFor(exercise, member);
  const split = disputes.flatMap((d) => d.items.filter((i) => !i.decision && !i.agreed).map((i) => ({ ...i, candidateName: d.candidateName })));
  const moved = await model.startRulings(exercise.id, member.name);
  if (moved.count === 0) return res.status(409).json({ error: 'The discussion has already ended', code: 'DISCUSSION_ENDED' });
  await prisma.auditLog.create({
    data: { entityType: 'Vacancy', entityId: exercise.vacancyId, action: `Shortlisting committee discussion ended by ${member.name} (chair)`, payload: { stillSplit: split.length } }
  });
  const vacancy = await vacancyModel.findById(exercise.vacancyId);
  const note = split.length ? `${split.length} item${split.length === 1 ? '' : 's'} still split` : 'nothing - every item was settled in the discussion';
  for (const m of othersThanChair(exercise)) await emailMember(m, vacancy, exercise, 'discussionEnded', { note });
  broadcastDashboardEvent('ShortlistCommitteeUpdated', { vacancyId: exercise.vacancyId });
  if (!split.length) await tellIfAllSettled(exercise, member);
  res.json({ message: split.length ? `The discussion has ended. Rule on the ${split.length} item(s) still split.` : 'The discussion has ended - nothing is left to rule on.' });
}

// DELETE rulings/start - the chair reopens the discussion: votes on items
// still split can change again; rulings already made stand.
async function reopenDiscussion(req, res) {
  const member = await loadMember(req, res);
  if (!member) return;
  const { exercise } = member;
  if (exercise.status !== 'Moderation') return res.status(422).json({ error: 'The discussion is part of the joint review, once rating has closed' });
  if (!member.isChair) return res.status(403).json({ error: 'Only the chair reopens the discussion' });
  if (scoringOf(exercise) < 2) return res.status(422).json({ error: 'This exercise is settled by the chair alone' });
  const moved = await model.reopenDiscussion(exercise.id);
  if (moved.count === 0) return res.status(409).json({ error: 'The discussion is already open', code: 'DISCUSSION_OPEN' });
  await prisma.auditLog.create({
    data: { entityType: 'Vacancy', entityId: exercise.vacancyId, action: `Shortlisting committee discussion reopened by ${member.name} (chair)`, payload: {} }
  });
  const vacancy = await vacancyModel.findById(exercise.vacancyId);
  for (const m of othersThanChair(exercise)) await emailMember(m, vacancy, exercise, 'discussionReopened', { note: `${member.name} (chair) reopened it` });
  broadcastDashboardEvent('ShortlistCommitteeUpdated', { vacancyId: exercise.vacancyId });
  res.json({ message: 'The discussion is open again - members can change their votes on the items still split.' });
}

// POST decisions/withdraw { applicationId, criterionId, reason } - whoever
// may rule on that applicant withdraws a ruling (16 Dec 2026), giving a
// reason (10+ characters). The ruling is kept in withdrawnRulings (and the
// report), the item is split again and the discussion reopens for everyone.
async function withdrawRuling(req, res) {
  const member = await loadMember(req, res);
  if (!member) return;
  const { exercise } = member;
  if (exercise.status !== 'Moderation') return res.status(422).json({ error: 'Rulings can be withdrawn only during the joint review' });
  const applicationId = Number(req.body.applicationId);
  const reason = typeof req.body.reason === 'string' ? req.body.reason.trim().slice(0, 2000) : '';
  if (reason.length < 10) return res.status(400).json({ error: 'Say why you are withdrawing the ruling (10 characters or more)', code: 'REASON_REQUIRED' });
  const entry = (await disputesFor(exercise, member)).find((d) => d.applicationId === applicationId);
  const item = entry?.items.find((i) => i.criterionId === req.body.criterionId);
  if (!item || !item.decision) return res.status(404).json({ error: 'There is no ruling on that item' });
  if (!entry.canRule) return res.status(403).json({ error: 'Only whoever rules on this applicant can withdraw its ruling' });
  const decision = (exercise.decisions || []).find((d) => d.applicationId === applicationId && d.criterionId === item.criterionId);
  const done = await model.withdrawDecision(exercise, decision, { withdrawnReason: reason, withdrawnBy: member.name, withdrawnAt: new Date() });
  if (!done) return res.status(409).json({ error: 'That ruling has already been withdrawn' });
  await prisma.auditLog.create({
    data: {
      entityType: 'Vacancy', entityId: exercise.vacancyId, action: `Shortlisting committee ruling withdrawn by ${member.name}`,
      payload: { applicationId, criterionId: item.criterionId, outcome: decision.outcome, reason }
    }
  });
  const vacancy = await vacancyModel.findById(exercise.vacancyId);
  const note = `${member.name} withdrew the ruling on "${item.label}" for ${entry.candidateName} - ${reason}`;
  for (const m of exercise.members.filter((x) => x.id !== member.id)) await emailMember(m, vacancy, exercise, 'discussionReopened', { note });
  broadcastDashboardEvent('ShortlistCommitteeUpdated', { vacancyId: exercise.vacancyId });
  res.json({ message: 'Ruling withdrawn. The item is split again and the discussion is open - members can change their votes on it.' });
}

// Whether the member may open this document - one of their own applicants'
// (answering when not) - recording that they did.
async function mayOpenFile(req, res) {
  const member = await loadMember(req, res);
  if (!member) return false;
  const { filename } = req.params;
  const owned = await model.findAssignmentOwningFile(member.id, `/api/files/${filename}`);
  if (!owned) {
    res.status(403).json({ error: 'You do not have access to this file' });
    return false;
  }
  await accessLog.record(req, {
    action: 'Opened a document (shortlisting committee)', vacancyId: owned.application.vacancyId, applicationId: owned.applicationId,
    candidateIds: [owned.application.candidateId], detail: { document: filename }, committeeMember: member
  });
  return true;
}

// GET a document of one of the member's own applicants (?download=1&name= to save it).
async function file(req, res) {
  if (!(await mayOpenFile(req, res))) return;
  sendUploadedFile(res, req.params.filename, downloadOptions(req));
}

// GET what the document viewer shows for it.
async function filePreview(req, res) {
  if (!(await mayOpenFile(req, res))) return;
  await sendPreview(res, req.params.filename);
}

// PUT revise - scoring 2, at the joint review: a member changes their own
// vote on a disputed essential criterion, with the reason; the change is
// kept. Only their counted vote (submitted, not stood down), only while the
// item is disputed and the chair hasn't ruled.
async function revise(req, res) {
  const member = await loadMember(req, res);
  if (!member) return;
  const { exercise } = member;
  if (exercise.status !== 'Moderation') return res.status(422).json({ error: 'Votes are changed at the joint review, once rating has closed' });
  if (scoringOf(exercise) < 2) return res.status(422).json({ error: 'This exercise is settled by the chair alone' });
  const applicationId = Number(req.params.applicationId);
  const criterion = exercise.criteria.find((c) => c.id === req.body.criterionId);
  if (!criterion || criterion.kind !== 'Essential') return res.status(400).json({ error: 'Choose an essential criterion' });
  const value = Number(req.body.value);
  if (value !== committee.MET && value !== committee.NOT_MET) return res.status(400).json({ error: 'Choose Met or Not met' });
  const reason = typeof req.body.reason === 'string' ? req.body.reason.trim().slice(0, 2000) : '';
  if (reason.length < 10) return res.status(400).json({ error: 'Say why you are changing your vote (10 characters or more)' });
  if (reviewPhase(exercise) === 'rulings') {
    return res.status(409).json({ error: 'The chair has ended the discussion - votes can no longer be changed', code: 'DISCUSSION_ENDED' });
  }

  const disputes = await disputesFor(exercise, member);
  const item = disputes.find((d) => d.applicationId === applicationId)?.items.find((i) => i.criterionId === criterion.id);
  if (!item) return res.status(422).json({ error: 'That item is not in dispute' });
  if (!item.canRevise) {
    return res.status(422).json({ error: item.decision ? 'The chair has already ruled on this item' : 'Only a member whose submitted vote counts on this applicant can change it' });
  }
  if (item.myVote === value) return res.status(422).json({ error: 'That is already your vote' });
  const assignment = await model.findAssignment(member.id, applicationId);
  if (!assignment) return res.status(404).json({ error: 'That applicant is not on your list' });
  await model.reviseRating(assignment.id, criterion.id, { fromValue: item.myVote, toValue: value, reason, memberName: member.name });
  broadcastDashboardEvent('ShortlistCommitteeUpdated', { vacancyId: exercise.vacancyId });
  res.json({ message: 'Your vote has been changed.' });
}

// GET scores - scoring 2, from the joint review on: every member sees the
// committee's scores - each applicant's result and every member's ratings -
// except for applicants they stood down from (the chair sees all).
async function scores(req, res) {
  const member = await loadMember(req, res);
  if (!member) return;
  const { exercise } = member;
  if (exercise.status !== 'Moderation') return res.status(422).json({ error: 'The committee\'s scores are shown once rating has closed' });
  const { rows } = await computeRanking(exercise);
  res.json({
    criteria: exercise.criteria,
    points: scoringOf(exercise) >= 2 ? committee.sheetPoints(exercise.criteria).points : null,
    passMark: scoringOf(exercise) >= 2 ? committee.PASS_MARK : null,
    applicants: rows
      .filter((r) => member.isChair || !r.raters.some((x) => x.memberId === member.id && x.conflict))
      .map((r) => ({
        applicationId: r.applicationId, candidateName: r.candidateName, rank: r.rank, band: r.band, consensus: r.consensus || null,
        score: r.score, essentialPoints: r.essentialPoints ?? null, desirablePoints: r.desirablePoints ?? null, disputed: r.disputed,
        raters: r.raters.filter((x) => x.submitted && !x.conflict).map((x) => ({
          name: x.name, ratings: Object.fromEntries(Object.entries(x.ratings).map(([k, v]) => [k, v.value]))
        }))
      }))
  });
}

// GET advert - the vacancy as advertised, shown beside the applicant while
// rating (UAT, 3 Dec 2026). The public advert only: toPublicVacancy strips
// the requisition and every HR-only column.
async function advert(req, res) {
  const member = await loadMember(req, res);
  if (!member) return;
  const vacancy = await vacancyModel.findByIdWithDetails(member.exercise.vacancyId);
  if (!vacancy) return res.status(404).json({ error: 'Vacancy not found' });
  const { position, ...advertised } = vacancy; // the position row carries headcount - not for the committee
  res.json(toPublicVacancy(advertised));
}

// POST close - the chair or the secretary closes the exercise once every
// disputed item is settled (UAT, 14 Dec 2026): the same close as HR's
// (shortlistCommitteeController.closeExercise). HR then proposes the
// interview shortlist from the committee's ranking, as before.
async function close(req, res) {
  const member = await loadMember(req, res);
  if (!member) return;
  if (!member.isChair && !member.isSecretary) return res.status(403).json({ error: 'The chair or the secretary closes the exercise' });
  if (member.exercise.status !== 'Moderation') return res.status(422).json({ error: 'The exercise can be closed once rating has closed and the joint review is under way' });
  const result = await closeExercise(req, member.exercise, { staffId: null, byName: `${member.name} (${member.isChair ? 'chair' : 'secretary'})` });
  if (result.status !== 200) return res.status(result.status).json(result.body);
  res.json({ message: 'The shortlisting exercise is closed. Thank you - HR will print the shortlisting report for signature.' });
}

const memberLabel = (member) => `${member.name} (${member.isChair ? 'chair' : 'secretary'})`;

// PATCH sheet - the secretary (the chair when there is none) edits the
// assessment sheet before it is locked (UAT, 14 Dec 2026).
async function updateSheet(req, res) {
  const member = await loadMember(req, res);
  if (!member) return;
  if (!sheetEditor(member, member.exercise)) return res.status(403).json({ error: 'The secretary prepares the assessment sheet' });
  let sheet;
  try {
    sheet = sheetChanges(member.exercise, req.body || {});
  } catch (err) {
    return sendError(res, err, 400);
  }
  if (sheet.error) return res.status(sheet.status).json({ error: sheet.error, ...(sheet.code ? { code: sheet.code } : {}) });
  await prisma.shortlistExercise.update({ where: { id: member.exercise.id }, data: sheet.data });
  await prisma.auditLog.create({ data: { entityType: 'Vacancy', entityId: member.exercise.vacancyId, action: `Assessment sheet edited by ${memberLabel(member)}`, performedById: null, payload: { fields: Object.keys(sheet.data) } } });
  broadcastDashboardEvent('ShortlistCommitteeUpdated', { vacancyId: member.exercise.vacancyId });
  return view(req, res);
}

// POST / DELETE sheet/lock - the secretary (the chair when there is none) locks or unlocks it.
async function lockSheet(req, res) {
  const member = await loadMember(req, res);
  if (!member) return;
  if (!sheetEditor(member, member.exercise)) return res.status(403).json({ error: 'The secretary locks the assessment sheet' });
  const result = await setSheetLock(member.exercise, req.method !== 'DELETE', { byName: memberLabel(member) });
  if (result.status !== 200) return res.status(result.status).json(result.body);
  return view(req, res);
}

// POST open - the chair opens rating (the same as HR's).
async function openRating(req, res) {
  const member = await loadMember(req, res);
  if (!member) return;
  if (!member.isChair) return res.status(403).json({ error: 'The chair opens rating' });
  if (member.exercise.status !== 'Setup') return res.status(409).json({ error: 'Rating has already been opened' });
  const result = await openRatingFor(req, member.exercise, { byName: memberLabel(member) });
  if (result.status !== 200) return res.status(result.status).json(result.body);
  res.json({ message: `Rating is open: ${result.body.applicants} applicant(s) were given out, and every member has been emailed their link.` });
}

// POST moderation - the chair closes rating and starts the joint review on
// the disputed items. Never over members who haven't submitted - HR can.
async function startModeration(req, res) {
  const member = await loadMember(req, res);
  if (!member) return;
  if (!member.isChair) return res.status(403).json({ error: 'The chair starts the joint review' });
  if (member.exercise.status !== 'Rating') return res.status(409).json({ error: 'Rating has already closed' });
  const result = await startModerationFor(req, member.exercise, { byName: memberLabel(member) });
  if (result.status !== 200) {
    if (result.body?.code === 'MEMBERS_NOT_SUBMITTED') {
      return res.status(409).json({ ...result.body, error: `${result.body.error}. Ask them to submit, or ask HR to close rating.` });
    }
    return res.status(result.status).json(result.body);
  }
  return view(req, res);
}


// Once closed (17 Dec 2026) the link opens the report for the member to sign.
// POST /:token/report/sign - they sign it (reportSigningService).
async function signReport(req, res) {
  const member = await loadMember(req, res, { forSigning: true });
  if (!member) return;
  if (!req.signingReport) return res.status(409).json({ error: 'The report is ready to sign once the exercise has closed' });
  return signing.signOnLink(req, res, { report: req.signingReport, key: `committee:${member.id}`, name: member.name, method: verification.methodFor(member) });
}

// Handing over their place (17 Dec 2026, services/seatHandoverService.js).
const { handover, requestHandover, withdrawHandover } = require('../services/seatHandoverService').linkHandlers('Shortlisting', (req, res) => loadMember(req, res));

module.exports = {
  handover, requestHandover, withdrawHandover,
  signReport, sendCode, verify, signInWithMicrosoft, signOut, view, applicant, advert, scores, revise, saveRatings, declareConflict, submit, decide, close, file, filePreview,
  updateSheet, lockSheet, openRating, startModeration, endDiscussion, reopenDiscussion, withdrawRuling, reviewPhase, pendingFor, disputesFor
};
