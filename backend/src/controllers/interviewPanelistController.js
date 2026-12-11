const model = require('../models/interviewPanelModel');
const rules = require('../services/interviewPanelService');
const { computeResults } = require('./interviewPanelController');
const { sendUploadedFile, sendPreview, downloadOptions } = require('./fileController');
const accessLog = require('../services/accessLogService');
const verification = require('../services/committeeVerificationService');
const vacancyModel = require('../models/vacancyModel');
const { toPublicVacancy } = require('../utils/publicVacancy');
const { broadcastDashboardEvent } = require('../realtime/dashboardSocket');
const { sendMail } = require('../utils/mailer');
const { escapeHtml } = require('../utils/interviewFormat');
const { verifyIdToken, EntraAuthError } = require('../services/entraAuthService');
const { internalFrontendUrl } = require('../config/frontendUrl');

// Public - an interview panelist's private link (UAT, 8 Dec 2026). Signed
// in like a shortlisting committee member (committeeVerificationService,
// scope 'interview'): Microsoft for a UCAA address, an emailed code
// otherwise. The panelist sees every candidate the panel interviews and can
// score any of them at any time once scoring is open - the candidate being
// there is what matters, not the booked time. Their marks are private until
// every panelist has scored that candidate; then everyone's are shown, and
// where the totals are more than REVIEW_GAP apart the panel reviews them:
// each panelist may change their own marks with a reason (kept), and the
// chair confirms the result - or the secretary, if the chair stood down for
// that candidate.

const SCOPE = 'interview';
// A panel EXCO sent back for review lists the candidates already recorded too.
const onList = (panel) => (r) => r.roundStatus === 'Scheduled' || (Boolean(panel.reopenedAt) && r.roundStatus === 'Completed');
const MIN_REASON = 10;

async function loadPanelist(req, res, { verified = true } = {}) {
  const panelist = await model.findPanelistByToken(req.params.token);
  if (!panelist) { res.status(410).json({ error: 'This link is no longer valid - ask HR for the current one' }); return null; }
  req.committeeMember = { id: panelist.id, name: `${panelist.name} (interview panel)`, email: panelist.email };
  const { panel } = panelist;
  if (panel.status === 'Setup') { res.status(410).json({ error: 'Scoring has not opened yet - HR will let you know' }); return null; }
  if (panel.status === 'Closed') { res.status(410).json({ error: 'This interview panel has closed. Thank you.' }); return null; }
  if (panel.accessExpiresAt && new Date(panel.accessExpiresAt) <= new Date()) {
    res.status(410).json({ error: 'Access to this interview panel has ended. Please contact HR if you still need it.' }); return null;
  }
  if (verified && !verification.isVerified(req, panelist, new Date(), SCOPE)) {
    const method = verification.methodFor(panelist);
    res.status(401).json({
      error: method === 'microsoft' ? 'Sign in with your UCAA Microsoft account to open this page' : 'Enter the code we email you to open this page',
      code: 'VERIFICATION_REQUIRED',
      method,
      signInUrl: method === 'microsoft' ? `${internalFrontendUrl}/interview-panel/${panelist.token}` : null,
      name: panelist.name,
      email: verification.maskEmail(panelist.email),
      vacancy: { jobRef: panel.vacancy?.jobRef, title: panel.vacancy?.title },
      codeSent: Boolean(panelist.codeSentAt && panelist.codeExpiresAt && new Date(panelist.codeExpiresAt) > new Date())
    });
    return null;
  }
  return panelist;
}

// --- sign-in (as shortlistPanelController) ---

async function sendCode(req, res) {
  const panelist = await loadPanelist(req, res, { verified: false });
  if (!panelist) return;
  if (verification.methodFor(panelist) === 'microsoft') return res.status(400).json({ error: 'Sign in with your UCAA Microsoft account instead', code: 'USE_MICROSOFT' });
  const wait = verification.resendWait(panelist);
  if (wait > 0) return res.status(429).json({ error: `A code was sent a moment ago - you can ask for another in ${wait} seconds`, code: 'CODE_RECENTLY_SENT', retryAfter: wait });
  const { code, data } = verification.issueCode(panelist, new Date(), SCOPE);
  await model.updatePanelist(panelist.id, data);
  const vacancy = panelist.panel.vacancy || {};
  const sent = await sendMail({
    from: 'public',
    to: panelist.email,
    subject: 'Your sign-in code for the interview panel',
    html: `<p>Dear ${escapeHtml(panelist.name)},</p>
<p>Your code to open the interview panel page for <strong>${escapeHtml(vacancy.jobRef || '')} ${escapeHtml(vacancy.title || '')}</strong> is:</p>
<p style="font-size:28px;font-weight:700;letter-spacing:6px;margin:12px 0">${code}</p>
<p>It works for ${verification.CODE_MINUTES === 1 ? '1 minute' : `${verification.CODE_MINUTES} minutes`}, so enter it straight away. If you didn't ask for it, ignore this email and let HR know.</p>
<p>UCAA Human Resources</p>`
  }).catch(() => null);
  if (!sent) return res.status(502).json({ error: 'We could not send the code just now - please try again in a minute, or contact HR', code: 'CODE_NOT_SENT' });
  res.json({ message: `We have emailed a code to ${verification.maskEmail(panelist.email)}.`, email: verification.maskEmail(panelist.email), minutes: verification.CODE_MINUTES });
}

async function signInWithMicrosoft(req, res) {
  const panelist = await loadPanelist(req, res, { verified: false });
  if (!panelist) return;
  if (verification.methodFor(panelist) !== 'microsoft') return res.status(400).json({ error: 'This link signs in with an emailed code', code: 'USE_CODE' });
  let identity;
  try {
    identity = await verifyIdToken(req.body?.idToken, 'candidate');
  } catch (err) {
    if (err instanceof EntraAuthError) return res.status(err.status).json({ error: err.message });
    throw err;
  }
  if (identity.email !== String(panelist.email).trim().toLowerCase()) {
    return res.status(403).json({
      error: `This link is for ${verification.maskEmail(panelist.email)} - sign in with that Microsoft account (you signed in as ${identity.email})`,
      code: 'WRONG_ACCOUNT'
    });
  }
  await model.updatePanelist(panelist.id, { verifiedAt: new Date() });
  verification.setSession(req, res, panelist, new Date(), SCOPE);
  res.json({ message: 'Signed in.' });
}

async function verify(req, res) {
  const panelist = await loadPanelist(req, res, { verified: false });
  if (!panelist) return;
  if (verification.methodFor(panelist) === 'microsoft') return res.status(400).json({ error: 'Sign in with your UCAA Microsoft account instead', code: 'USE_MICROSOFT' });
  const result = verification.checkCode(panelist, req.body?.code, new Date(), SCOPE);
  if (!result.ok) {
    if (result.reason === 'wrong') {
      await model.updatePanelist(panelist.id, { codeAttempts: { increment: 1 } });
      return res.status(400).json({
        error: result.attemptsLeft > 0 ? `That code is not right - ${result.attemptsLeft} attempt${result.attemptsLeft === 1 ? '' : 's'} left` : 'That code is not right. Ask for a new code.',
        code: 'CODE_WRONG', attemptsLeft: result.attemptsLeft
      });
    }
    const message = { none: 'Ask for a code first', expired: 'That code has expired - ask for a new one', locked: 'Too many wrong attempts - ask for a new code' }[result.reason];
    return res.status(400).json({ error: message, code: `CODE_${result.reason.toUpperCase()}` });
  }
  await model.updatePanelist(panelist.id, { codeHash: null, codeExpiresAt: null, codeAttempts: 0, verifiedAt: new Date() });
  verification.setSession(req, res, panelist, new Date(), SCOPE);
  res.json({ message: 'Signed in.' });
}

async function signOut(req, res) {
  const panelist = await loadPanelist(req, res, { verified: false });
  if (!panelist) return;
  verification.clearSession(req, res, panelist, SCOPE);
  res.json({ message: 'Signed out.' });
}

// --- scoring ---

const mineOf = (row, panelist) => row.scores.find((s) => s.panelistId === panelist.id) || null;

// Who confirms a result the panel reviewed: the chair, or the secretary if
// the chair stood down for that candidate.
function confirmerFor(panel, row) {
  const chair = panel.panelists.find((p) => p.isChair);
  const chairOut = !chair || row.scores.some((s) => s.panelistId === chair.id && s.conflict);
  if (!chairOut) return chair;
  return panel.panelists.find((p) => p.isSecretary && !row.scores.some((s) => s.panelistId === p.id && s.conflict)) || null;
}

function stateOf(mine) {
  if (!mine) return 'notStarted';
  if (mine.conflict) return 'stoodDown';
  return mine.submitted ? 'submitted' : 'draft';
}

// GET - the panelist's list of candidates and where each stands.
async function view(req, res) {
  const panelist = await loadPanelist(req, res);
  if (!panelist) return;
  const { panel } = panelist;
  await model.attachRounds(panel.id, panel.vacancyId);
  const rows = await computeResults(panel);
  res.json({
    name: panelist.name,
    isChair: panelist.isChair,
    isSecretary: panelist.isSecretary,
    vacancy: panel.vacancy,
    criteria: panel.criteria,
    competencyWeight: panel.competencyWeight,
    passMark: rules.PASS_MARK,
    reviewGap: rules.REVIEW_GAP,
    panelists: panel.panelists.map((p) => ({ name: p.name, isChair: p.isChair, isSecretary: p.isSecretary })),
    // EXCO sent the report back: why, for every panelist to see.
    reopened: panel.reopenedAt ? { at: panel.reopenedAt, reason: panel.reopenReason } : null,
    candidates: rows.filter(onList(panel)).map((r) => {
      const mine = mineOf(r, panelist);
      return {
        roundId: r.roundId,
        candidateName: r.candidateName,
        roundNumber: r.roundNumber,
        scheduledDate: r.scheduledDate,
        state: stateOf(mine),
        myTotal: mine && !mine.conflict ? mine.total : null,
        panelDone: r.panelDone,
        scored: r.counted,
        needsReview: r.panelDone && r.needsReview,
        reviewed: r.reviewed,
        oral: r.panelDone && mine?.submitted ? r.oral : null
      };
    })
  });
}

// After a panelist's marks change: once everyone has scored a candidate and
// the totals are more than REVIEW_GAP apart, the panel's review starts -
// recorded on the round, so it lasts until the chair confirms the result.
async function startReviewIfFar(panel, roundId) {
  const row = (await computeResults(panel)).find((r) => r.roundId === roundId);
  if (row && row.panelDone && row.flagged && !row.panelReviewRequiredAt && !row.reviewed) await model.startReview(roundId, new Date());
}

async function loadRow(req, res, panelist) {
  const roundId = Number(req.params.roundId);
  if (!Number.isInteger(roundId)) { res.status(404).json({ error: 'That candidate is not on this panel\'s list' }); return null; }
  const rows = await computeResults(panelist.panel);
  const row = rows.find((r) => r.roundId === roundId && onList(panelist.panel)(r));
  if (!row) { res.status(404).json({ error: 'That candidate is not on this panel\'s list' }); return null; }
  return row;
}

// GET one candidate - their profile and documents, the panelist's own
// marks, and - once every panelist has scored them - everyone's.
async function candidate(req, res) {
  const panelist = await loadPanelist(req, res);
  if (!panelist) return;
  const row = await loadRow(req, res, panelist);
  if (!row) return;
  const { panel } = panelist;
  const app = await model.findCandidateForPanel(row.applicationId);
  const fileUrl = (url) => (url ? `/api/interview-panel/${req.params.token}/files/${url.split('/').pop()}` : null);
  await accessLog.record(req, {
    action: 'Viewed a candidate (interview panel)', vacancyId: app.vacancyId, applicationId: app.id, candidateIds: [app.candidateId], committeeMember: req.committeeMember
  });
  const mine = mineOf(row, panelist);
  const confirmer = confirmerFor(panel, row);
  // Not for a panelist who stood down for this candidate.
  const shown = row.panelDone && Boolean(mine?.submitted);
  res.json({
    roundId: row.roundId,
    roundNumber: row.roundNumber,
    scheduledDate: row.scheduledDate,
    candidate: app.candidate,
    whyThisRole: app.whyThisRole,
    documents: app.documents.map((d) => ({ ...d, fileUrl: fileUrl(d.fileUrl) })),
    coverLetterUrl: fileUrl(app.coverLetterUrl),
    criteria: panel.criteria,
    mine: mine ? { marks: mine.marks, comments: mine.comments, comment: mine.comment, total: mine.total, submitted: mine.submitted, conflict: mine.conflict ? { reason: mine.conflictReason } : null, changes: mine.changes } : null,
    editable: !mine || (!mine.submitted && !mine.conflict),
    panelDone: row.panelDone,
    waitingFor: row.panelDone ? [] : panel.panelists
      .filter((p) => !row.scores.some((s) => s.panelistId === p.id && (s.submitted || s.conflict)))
      .map((p) => p.name),
    panel: shown ? {
      scores: row.scores.filter((s) => s.submitted && !s.conflict).map((s) => ({ name: s.name, total: s.total, marks: s.marks, comment: s.comment, changes: s.changes })),
      oral: row.oral, spread: row.spread, flagged: row.flagged, needsReview: row.needsReview,
      review: row.reviewed ? { note: row.panelReviewNote, by: row.panelReviewedBy, at: row.panelReviewedAt } : null,
      // At EXCO's review any submitted marks may change, not only far-apart ones.
      canRevise: (row.needsReview || Boolean(panel.reopenedAt)) && Boolean(mine?.submitted),
      canConfirm: row.needsReview && confirmer?.id === panelist.id,
      confirmer: confirmer?.name || null
    } : null
  });
}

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

function readComments(criteria, input) {
  const comments = {};
  for (const c of criteria) {
    const text = typeof input?.[c.id] === 'string' ? input[c.id].trim().slice(0, 2000) : '';
    if (text) comments[c.id] = text;
  }
  return comments;
}

// PUT marks { marks, comments, comment } - saves the panelist's marks for
// one candidate (a draft - partial is fine) until they submit them.
async function saveMarks(req, res) {
  const panelist = await loadPanelist(req, res);
  if (!panelist) return;
  const row = await loadRow(req, res, panelist);
  if (!row) return;
  const mine = mineOf(row, panelist);
  if (mine?.conflict) return res.status(422).json({ error: 'You stood down for this candidate' });
  if (mine?.submitted) return res.status(422).json({ error: 'You have submitted your marks for this candidate - they can only change at the panel\'s review' });
  const { criteria } = panelist.panel;
  const { marks, error } = readMarks(criteria, req.body?.marks, { partial: true });
  if (error) return res.status(400).json({ error });
  const comment = typeof req.body?.comment === 'string' ? req.body.comment.trim().slice(0, 4000) || null : null;
  await model.saveScore(panelist.id, row.roundId, { marks, comments: readComments(criteria, req.body?.comments), comment });
  res.json({ saved: true, total: rules.totalOf(criteria, marks) });
}

// POST submit - final for this candidate: every criterion marked.
async function submit(req, res) {
  const panelist = await loadPanelist(req, res);
  if (!panelist) return;
  const row = await loadRow(req, res, panelist);
  if (!row) return;
  const mine = mineOf(row, panelist);
  if (mine?.conflict) return res.status(422).json({ error: 'You stood down for this candidate' });
  if (mine?.submitted) return res.status(409).json({ error: 'You have already submitted your marks for this candidate' });
  const { criteria } = panelist.panel;
  // The marks sent with the submit are saved first, so one call does both.
  if (req.body?.marks) {
    const { marks, error } = readMarks(criteria, req.body.marks, { partial: false });
    if (error) return res.status(400).json({ error });
    const comment = typeof req.body.comment === 'string' ? req.body.comment.trim().slice(0, 4000) || null : null;
    await model.saveScore(panelist.id, row.roundId, { marks, comments: readComments(criteria, req.body.comments), comment });
  }
  const score = await model.findScore(panelist.id, row.roundId);
  if (!score || !rules.complete(criteria, score.marks)) return res.status(422).json({ error: 'Give a mark for every criterion before you submit' });
  const result = await model.submitScore(score.id, new Date());
  if (result.count === 0) return res.status(409).json({ error: 'You have already submitted your marks for this candidate' });
  await startReviewIfFar(panelist.panel, row.roundId);
  broadcastDashboardEvent('InterviewPanelUpdated', { vacancyId: panelist.panel.vacancyId });
  res.json({ message: 'Your marks have been submitted.' });
}

// POST conflict { reason } - the panelist stands down for this candidate
// (before submitting); any marks they saved are cleared.
async function declareConflict(req, res) {
  const panelist = await loadPanelist(req, res);
  if (!panelist) return;
  const row = await loadRow(req, res, panelist);
  if (!row) return;
  const mine = mineOf(row, panelist);
  if (mine?.submitted) return res.status(422).json({ error: 'You have already submitted your marks for this candidate' });
  if (mine?.conflict) return res.status(409).json({ error: 'You have already stood down for this candidate' });
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 1000) : '';
  if (reason.length < 3) return res.status(400).json({ error: 'Please say briefly why' });
  await model.saveScore(panelist.id, row.roundId, { marks: {}, comments: null, comment: null, conflictAt: new Date(), conflictReason: reason });
  await startReviewIfFar(panelist.panel, row.roundId);
  broadcastDashboardEvent('InterviewPanelUpdated', { vacancyId: panelist.panel.vacancyId });
  res.json({ message: 'Recorded. You won\'t score this candidate.' });
}

// PUT revise { marks, reason } - at the panel's review of a result whose
// totals are far apart: the panelist changes their own submitted marks,
// with the reason; each changed mark is kept.
async function revise(req, res) {
  const panelist = await loadPanelist(req, res);
  if (!panelist) return;
  const row = await loadRow(req, res, panelist);
  if (!row) return;
  const mine = mineOf(row, panelist);
  // At EXCO's review (a reopened panel) any submitted marks may change.
  if (!row.panelDone || !(row.needsReview || panelist.panel.reopenedAt)) {
    return res.status(422).json({ error: 'Marks are changed only at the panel\'s review of a result whose totals are far apart' });
  }
  if (!mine?.submitted || mine.conflict) return res.status(422).json({ error: 'Only a panelist whose submitted marks count can change them' });
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 2000) : '';
  if (reason.length < MIN_REASON) return res.status(400).json({ error: 'Say why you are changing your marks (10 characters or more)' });
  const { criteria } = panelist.panel;
  const { marks, error } = readMarks(criteria, req.body?.marks, { partial: false });
  if (error) return res.status(400).json({ error });
  const changes = criteria
    .filter((c) => Number(mine.marks?.[c.id]) !== marks[c.id])
    .map((c) => ({ criterionId: c.id, fromValue: mine.marks?.[c.id] ?? null, toValue: marks[c.id], reason, panelistName: panelist.name }));
  if (changes.length === 0) return res.status(422).json({ error: 'Those are already your marks' });
  await model.reviseScore(mine.scoreId, marks, changes);
  await startReviewIfFar(panelist.panel, row.roundId);
  broadcastDashboardEvent('InterviewPanelUpdated', { vacancyId: panelist.panel.vacancyId });
  res.json({ message: 'Your marks have been changed.' });
}

// POST confirm { note } - the chair (or the secretary, if the chair stood
// down for the candidate) confirms a reviewed result, with the panel's note.
async function confirm(req, res) {
  const panelist = await loadPanelist(req, res);
  if (!panelist) return;
  const row = await loadRow(req, res, panelist);
  if (!row) return;
  if (!row.panelDone || !row.needsReview) return res.status(422).json({ error: 'There is nothing waiting for confirmation on this candidate' });
  const confirmer = confirmerFor(panelist.panel, row);
  if (confirmer?.id !== panelist.id) {
    return res.status(403).json({ error: confirmer ? `${confirmer.name} confirms this result` : 'The chair stood down for this candidate and there is no secretary - ask HR' });
  }
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 2000) : '';
  if (note.length < MIN_REASON) return res.status(400).json({ error: 'Record what the panel agreed (10 characters or more)' });
  await model.updateRound(row.roundId, { panelReviewNote: note, panelReviewedAt: new Date(), panelReviewedBy: panelist.name });
  broadcastDashboardEvent('InterviewPanelUpdated', { vacancyId: panelist.panel.vacancyId });
  res.json({ message: 'The result is confirmed.' });
}

// --- documents and the advert ---

async function mayOpenFile(req, res) {
  const panelist = await loadPanelist(req, res);
  if (!panelist) return false;
  const { filename } = req.params;
  const owned = await model.findRoundOwningFile(panelist.panel.id, `/api/files/${filename}`);
  if (!owned) { res.status(403).json({ error: 'You do not have access to this file' }); return false; }
  await accessLog.record(req, {
    action: 'Opened a document (interview panel)', vacancyId: owned.application.vacancyId, applicationId: owned.applicationId,
    candidateIds: [owned.application.candidateId], detail: { document: filename }, committeeMember: req.committeeMember
  });
  return true;
}

async function file(req, res) {
  if (!(await mayOpenFile(req, res))) return;
  sendUploadedFile(res, req.params.filename, downloadOptions(req));
}

async function filePreview(req, res) {
  if (!(await mayOpenFile(req, res))) return;
  await sendPreview(res, req.params.filename);
}

async function advert(req, res) {
  const panelist = await loadPanelist(req, res);
  if (!panelist) return;
  const vacancy = await vacancyModel.findByIdWithDetails(panelist.panel.vacancyId);
  if (!vacancy) return res.status(404).json({ error: 'Vacancy not found' });
  const { position, ...advertised } = vacancy;
  res.json(toPublicVacancy(advertised));
}

module.exports = { sendCode, verify, signInWithMicrosoft, signOut, view, candidate, saveMarks, submit, declareConflict, revise, confirm, file, filePreview, advert };
