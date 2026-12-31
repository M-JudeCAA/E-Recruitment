const model = require('../models/interviewPanelModel');
const rules = require('../services/interviewPanelService');
const prisma = require('../config/db');
const signing = require('../services/reportSigningService');
const { sendError } = require('../utils/errorResponse');
const {
  computeResults, closePanel, scorersOf, sheetChanges, sheetEditor, setSheetLock, setupAccess, openScoringFor, enterAssessmentMark, missingMarks,
  enterPanelistMarks, confirmationsOf, entriesOf, stateOf
} = require('./interviewPanelController');
const fs = require('fs');
const { sendUploadedFile, sendPreview, downloadOptions } = require('./fileController');
const accessLog = require('../services/accessLogService');
const verification = require('../services/committeeVerificationService');
const vacancyModel = require('../models/vacancyModel');
const { toPublicVacancy } = require('../utils/publicVacancy');
const { broadcastDashboardEvent } = require('../realtime/dashboardSocket');
const { sendMail } = require('../utils/mailer');
const { escapeHtml, formatDay, localDay } = require('../utils/interviewFormat');
const showDate = (d) => formatDay(localDay(d));
const { seatWork } = require('../utils/seats');
const { verifyIdToken, EntraAuthError } = require('../services/entraAuthService');
const { internalFrontendUrl } = require('../config/frontendUrl');

// Public - an interview panelist's private link (UAT, 8 Dec 2026). Signed
// in like a shortlisting committee member (committeeVerificationService,
// scope 'interview'): Microsoft for a UCAA address, an emailed code
// otherwise. The panelist sees every candidate the panel interviews and can
// score any of them at any time once scoring is open - the candidate being
// there is what matters, not the booked time. Their marks are private until
// every scoring panelist has scored that candidate; then everyone's are
// shown. A panelist may change their own submitted marks until the panel
// closes, with a reason (kept). No review of far-apart totals (UAT, 14 Dec
// 2026).
//
// The secretary scores nobody (UAT, 14 Dec 2026): their link shows how
// scoring stands and lets them - or the chair - close the panel once every
// candidate is scored. A secretary who scored before then keeps those marks.
//
// Before scoring (UAT, 14 Dec 2026): once the DHRA approves the panel the
// chair's and secretary's links work. The secretary - the chair when there
// is none - edits the score sheet and locks it; the chair opens scoring.
// HR can do each of these too.
//
// The final interview's other assessments (15 Dec 2026): the secretary -
// the chair when there is none - enters each candidate's mark for each,
// with the signed result sheet; HR can too.

const SCOPE = 'interview';
// A panel EXCO sent back for review lists the candidates already recorded too.
const onList = (panel) => (r) => r.roundStatus === 'Scheduled' || (Boolean(panel.reopenedAt) && r.roundStatus === 'Completed');
const MIN_REASON = 10;

async function loadPanelist(req, res, { verified = true, forSigning = false } = {}) {
  const panelist = await model.findPanelistByToken(req.params.token);
  if (!panelist) { res.status(410).json({ error: 'This link is no longer valid - ask HR for the current one' }); return null; }
  req.committeeMember = { id: panelist.id, name: `${panelist.name} (interview panel)`, email: panelist.email };
  const { panel } = panelist;
  if (panelist.replacedAt && panel.status !== 'Closed') { res.status(410).json({ error: `You handed over your place on this interview panel on ${showDate(panelist.replacedAt)}. Thank you.`, code: 'SEAT_HANDED_OVER' }); return null; }
  if (panel.status === 'Setup' && !setupAccess(panel, panelist)) { res.status(410).json({ error: 'Scoring has not opened yet - HR will let you know' }); return null; }
  if (panel.status === 'Closed') {
    // Closed: the link opens only the report, for the panelists who sign it
    // (17 Dec 2026) - and the sign-in that gets them there.
    req.signingReport = forSigning || !verified ? await signing.openForSigning('Interview', panel.id, `interview:${panelist.id}`) : null;
    if (!req.signingReport) { res.status(410).json({ error: 'This interview panel has closed. Thank you.' }); return null; }
  } else if (panel.accessExpiresAt && new Date(panel.accessExpiresAt) <= new Date()) {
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

// The panelist's marks for a candidate - or, in a seat handed over to them,
// what the panelist before them submitted (inherited, not theirs to change).
const mineOf = (row, panelist) => seatWork(row.scores, panelist.id, 'panelistId');
// Marks stay private until the whole panel has scored a candidate - the
// predecessor's too: a substitute sees that they scored, not what.
const marksHidden = (mine, row) => Boolean(mine?.inherited) && !row.panelDone;

// The secretary scores nobody - unless they already had, before 14 Dec 2026.
const scoresHere = (panelist, row) => !panelist.isSecretary || row.scores.some((s) => s.panelistId === panelist.id);
// Who may close the panel from their link.
const mayClose = (panelist) => panelist.isChair || panelist.isSecretary;

// What still stops the panel closing, in plain words, for the chair and secretary.
function closeProblems(rows, panel) {
  const live = rows.filter(onList(panel));
  return {
    notScored: live.filter((r) => r.counted === 0).map((r) => r.candidateName),
    tooFew: live.filter((r) => r.counted > 0 && r.insufficient).map((r) => r.candidateName),
    assessments: missingMarks(live),
    drafts: live.flatMap((r) => r.scores.filter((s) => !s.submitted && !s.conflict).map((s) => `${s.name} (${r.candidateName})`)),
    ...confirmationsOf(panel, live)
  };
}



// GET - the panelist's list of candidates and where each stands.
async function view(req, res) {
  const panelist = await loadPanelist(req, res, { forSigning: true });
  if (!panelist) return;
  if (req.signingReport) {
    return res.json(signing.closedView({ name: panelist.name, vacancy: panelist.panel.vacancy, report: req.signingReport, key: `interview:${panelist.id}` }));
  }
  const { panel } = panelist;
  // Before scoring: the sheet, for the secretary to lock and the chair to open.
  if (panel.status === 'Setup') {
    return res.json({
      stage: 'Setup',
      name: panelist.name, isChair: panelist.isChair, isSecretary: panelist.isSecretary,
      vacancy: panel.vacancy, criteria: panel.criteria, assessments: rules.assessmentsOf(panel), passMark: rules.PASS_MARK,
      scores: !panelist.isSecretary, candidates: [],
      panelists: panel.panelists.map((p) => ({ name: p.name, isChair: p.isChair, isSecretary: p.isSecretary })),
      setup: {
        sheetLockedAt: panel.sheetLockedAt, sheetLockedBy: panel.sheetLockedBy,
        canEditSheet: sheetEditor(panelist, panel),
        canOpen: panelist.isChair,
        openProblems: panel.sheetLockedAt ? [] : [sheetEditor(panelist, panel) ? 'Lock the score sheet first.' : 'The secretary has not locked the score sheet yet.']
      }
    });
  }
  await model.attachRounds(panel.id, panel.vacancyId);
  const rows = await computeResults(panel);
  res.json({
    stage: panel.status,
    name: panelist.name,
    isChair: panelist.isChair,
    isSecretary: panelist.isSecretary,
    vacancy: panel.vacancy,
    criteria: panel.criteria,
    assessments: rules.assessmentsOf(panel),
    passMark: rules.PASS_MARK,
    // The secretary (the chair when there is none) enters the assessment marks.
    entersMarks: sheetEditor(panelist, panel),
    scores: !panelist.isSecretary || rows.some((r) => r.scores.some((s) => s.panelistId === panelist.id)),
    canClose: mayClose(panelist),
    closeProblems: mayClose(panelist) ? closeProblems(rows, panel) : null,
    // The panelist's look over the marks entered for them (31 Dec 2026).
    myMarks: {
      entered: rows.filter(onList(panel)).filter((r) => r.scores.some((s) => s.panelistId === panelist.id && s.enteredBy && (s.submitted || s.conflict))).length,
      confirmedAt: panelist.marksConfirmedAt || null,
      query: panelist.marksQuery || null,
      queriedAt: panelist.marksQueriedAt || null
    },
    panelists: panel.panelists.map((p) => ({
      name: p.name, isChair: p.isChair, isSecretary: p.isSecretary,
      // Who has confirmed the marks entered for them, for whoever enters them.
      ...(sheetEditor(panelist, panel) ? { marksConfirmedAt: p.marksConfirmedAt || null, marksQuery: p.marksQuery || null } : {})
    })),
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
        myTotal: mine && !mine.conflict && !marksHidden(mine, r) ? mine.total : null,
        // For whoever enters them: how many of the panelists' marks are in.
        entered: sheetEditor(panelist, panel) ? entriesOf(panel, r).filter((e) => e.state === 'submitted' || e.state === 'stoodDown').length : null,
        panelDone: r.panelDone,
        scored: r.counted,
        scorers: scorersOf(panel, { panelScores: r.scores }).length,
        reviewed: r.reviewed,
        // The secretary follows the results; a panelist sees them once they have scored.
        oral: r.panelDone && (mine?.submitted || panelist.isSecretary) ? r.oral : null,
        final: r.panelDone && (mine?.submitted || panelist.isSecretary) ? r.final : null,
        // For whoever enters them: each assessment's mark and the sheet's name.
        assessmentMarks: sheetEditor(panelist, panel)
          ? Object.fromEntries(rules.assessmentsOf(panel).map((a) => [a.id, {
            mark: r.assessmentMarks[a.id], sheetName: r.assessmentSheets[a.id]?.sheetName || null, by: r.assessmentSheets[a.id]?.by || null
          }]))
          : null
      };
    })
  });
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
  // Not for a panelist who stood down for this candidate; the secretary sees them.
  const shown = row.panelDone && (Boolean(mine?.submitted) || (panelist.isSecretary && !mine));
  res.json({
    roundId: row.roundId,
    roundNumber: row.roundNumber,
    scheduledDate: row.scheduledDate,
    candidate: app.candidate,
    whyThisRole: app.whyThisRole,
    documents: app.documents.map((d) => ({ ...d, fileUrl: fileUrl(d.fileUrl) })),
    coverLetterUrl: fileUrl(app.coverLetterUrl),
    criteria: panel.criteria,
    mine: !mine ? null
      : marksHidden(mine, row)
        ? { marks: {}, comments: {}, comment: null, total: null, submitted: mine.submitted, conflict: mine.conflict ? { reason: null } : null, changes: [], hidden: true }
        : { marks: mine.marks, comments: mine.comments, comment: mine.comment, total: mine.total, submitted: mine.submitted, conflict: mine.conflict ? { reason: mine.conflictReason } : null, changes: mine.changes },
    scores: scoresHere(panelist, row),
    // Panelists score on paper; the secretary enters the marks (31 Dec 2026).
    editable: false,
    // For the secretary (the chair when there is none): every panelist's entry, and the signed sheets.
    entry: sheetEditor(panelist, panel) ? {
      panelists: entriesOf(panel, row),
      scoreSheetName: row.scoreSheetName,
      scoreSheetUrl: fileUrl(row.scoreSheetUrl)
    } : null,
    panelDone: row.panelDone,
    waitingFor: row.panelDone ? [] : scorersOf(panel, { panelScores: row.scores })
      .filter((p) => !row.scores.some((s) => s.seatId === p.id && (s.submitted || s.conflict)))
      .map((p) => p.name),
    panel: shown ? {
      scores: row.scores.filter((s) => s.submitted && !s.conflict).map((s) => ({ name: s.name, total: s.total, marks: s.marks, comment: s.comment, changes: s.changes })),
      oral: row.oral, spread: row.spread, final: row.final,
      // A review confirmed before 14 Dec 2026, kept for the record.
      review: row.reviewed ? { note: row.panelReviewNote, by: row.panelReviewedBy, at: row.panelReviewedAt } : null,
      canRevise: false
    } : null,
    canRevise: false,
    // Scored by the panelist this one took over from.
    inheritedFrom: mine?.inherited ? mine.name : null
  });
}

// Since 31 Dec 2026 (the director's remarks) panelists score the oral
// interview on paper; the secretary enters their marks (enterMarks) and each
// panelist confirms what was entered for them, or says what is wrong.
const PAPER = 'Panelists score on paper - the secretary enters your marks from your signed sheet, and you confirm them here';
function scoredOnPaper(req, res) {
  res.status(403).json({ error: PAPER, code: 'SECRETARY_ENTERS_MARKS' });
}

// PUT candidates/:roundId/panelists/:panelistId/marks (multipart: marks
// JSON, comment, reason, standDown, sheet) - the secretary (the chair when
// there is none) enters one panelist's marks for one candidate, with the
// panelists' signed sheets the first time for that candidate.
async function enterMarks(req, res) {
  const drop = () => { if (req.file?.path) fs.promises.rm(req.file.path, { force: true }).catch(() => {}); };
  const panelist = await loadPanelist(req, res).catch((err) => { drop(); throw err; });
  if (!panelist) { drop(); return; }
  try {
    const { panel } = panelist;
    if (!sheetEditor(panelist, panel)) { drop(); return res.status(403).json({ error: 'The secretary enters the panelists\' marks' }); }
    if (panel.status !== 'Scoring') { drop(); return res.status(422).json({ error: 'Marks are entered once scoring is open' }); }
    const result = await enterPanelistMarks(req, panel, {
      roundId: req.params.roundId, panelistId: req.params.panelistId, body: req.body || {}, file: req.file, byName: panelistLabel(panelist)
    });
    if (result.status !== 200) { drop(); return res.status(result.status).json(result.body); }
    return view(req, res);
  } catch (err) {
    drop();
    throw err;
  }
}

// What a panelist has to look over: every candidate the secretary entered
// marks for them (counted, theirs - not a predecessor's).
async function enteredFor(panelist) {
  await model.attachRounds(panelist.panel.id, panelist.panel.vacancyId);
  const rows = (await computeResults(panelist.panel)).filter(onList(panelist.panel));
  return rows.filter((r) => r.scores.some((s) => s.panelistId === panelist.id && s.enteredBy && (s.submitted || s.conflict)));
}

// POST marks/confirm - the panelist confirms the marks entered for them.
async function confirmMarks(req, res) {
  const panelist = await loadPanelist(req, res);
  if (!panelist) return;
  if (panelist.panel.status !== 'Scoring') return res.status(422).json({ error: 'Marks are confirmed while the panel is scoring' });
  if ((await enteredFor(panelist)).length === 0) return res.status(422).json({ error: 'No marks have been entered for you yet' });
  await model.updatePanelist(panelist.id, { marksConfirmedAt: new Date(), marksQuery: null, marksQueriedAt: null });
  await prisma.auditLog.create({ data: {
    entityType: 'Vacancy', entityId: panelist.panel.vacancyId, action: `Interview marks confirmed by ${panelist.name}`, performedById: null
  } });
  broadcastDashboardEvent('InterviewPanelUpdated', { vacancyId: panelist.panel.vacancyId });
  return view(req, res);
}

// POST marks/query { reason } - something in the marks entered for them is
// wrong: the secretary (the chair when there is none) is emailed what.
async function queryMarks(req, res) {
  const panelist = await loadPanelist(req, res);
  if (!panelist) return;
  const { panel } = panelist;
  if (panel.status !== 'Scoring') return res.status(422).json({ error: 'Marks are queried while the panel is scoring' });
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 2000) : '';
  if (reason.length < MIN_REASON) return res.status(400).json({ error: 'Say what is wrong (10 characters or more)', code: 'REASON_REQUIRED' });
  if ((await enteredFor(panelist)).length === 0) return res.status(422).json({ error: 'No marks have been entered for you yet' });
  await model.updatePanelist(panelist.id, { marksConfirmedAt: null, marksQuery: reason, marksQueriedAt: new Date() });
  await prisma.auditLog.create({ data: {
    entityType: 'Vacancy', entityId: panel.vacancyId, action: `Interview marks queried by ${panelist.name}`, performedById: null, payload: { reason }
  } });
  const enterer = panel.panelists.find((p) => p.isSecretary) || panel.panelists.find((p) => p.isChair);
  if (enterer?.email && enterer.id !== panelist.id) {
    await sendMail({
      to: enterer.email,
      subject: `Interview marks to check - ${panel.vacancy?.title || 'interview panel'}`,
      html: `<p>Dear ${escapeHtml(enterer.name)},</p><p>${escapeHtml(panelist.name)} says something is wrong with the marks entered for them:</p><p><em>${escapeHtml(reason)}</em></p><p>Please check their signed score sheet and correct the marks on your panel link. They will be asked to confirm them again.</p>`
    });
  }
  broadcastDashboardEvent('InterviewPanelUpdated', { vacancyId: panel.vacancyId });
  return view(req, res);
}

// POST close { } - the chair or the secretary closes the panel from their
// link (UAT, 14 Dec 2026), once every candidate is scored - the same close
// as HR's (interviewPanelController.closePanel), never with marks saved but
// not submitted: those panelists submit first, or HR closes.
async function close(req, res) {
  const panelist = await loadPanelist(req, res);
  if (!panelist) return;
  if (!mayClose(panelist)) return res.status(403).json({ error: 'The chair or the secretary closes the panel' });
  const result = await closePanel(req, panelist.panel, { force: false, staffId: null, byName: `${panelist.name} (${panelist.isChair ? 'chair' : 'secretary'})` });
  if (result.status !== 200) {
    if (result.body?.code === 'SCORES_NOT_SUBMITTED') {
      return res.status(409).json({ ...result.body, error: `${result.body.error}. Ask them to submit, or ask HR to close the panel.` });
    }
    if (result.body?.code === 'MARKS_NOT_CONFIRMED') {
      return res.status(409).json({ ...result.body, error: `${result.body.error} Ask them to confirm on their link, or ask HR to close the panel.` });
    }
    return res.status(result.status).json(result.body);
  }
  res.json({ message: 'The interview panel is closed. Thank you - HR will print the interview report for signature.' });
}

// PUT candidates/:roundId/assessments/:assessmentId (multipart: score,
// sheet) - the secretary (the chair when there is none) enters a
// candidate's mark for one of the other assessments, with the signed
// result sheet (15 Dec 2026). HR can do it too.
async function enterMark(req, res) {
  const drop = () => { if (req.file?.path) fs.promises.rm(req.file.path, { force: true }).catch(() => {}); };
  const panelist = await loadPanelist(req, res).catch((err) => { drop(); throw err; });
  if (!panelist) { drop(); return; }
  try {
    const { panel } = panelist;
    if (!sheetEditor(panelist, panel)) { drop(); return res.status(403).json({ error: 'The secretary enters the assessment marks' }); }
    if (panel.status !== 'Scoring') { drop(); return res.status(422).json({ error: 'Assessment marks are entered once scoring is open' }); }
    const result = await enterAssessmentMark(req, panel, {
      roundId: req.params.roundId, assessmentId: req.params.assessmentId, value: req.body?.score, file: req.file, byName: panelistLabel(panelist)
    });
    if (result.status !== 200) { drop(); return res.status(result.status).json(result.body); }
    return view(req, res);
  } catch (err) {
    drop();
    throw err;
  }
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

const panelistLabel = (panelist) => `${panelist.name} (${panelist.isChair ? 'chair' : 'secretary'})`;

// PATCH sheet - the secretary (the chair when there is none) edits the score
// sheet before it is locked (UAT, 14 Dec 2026).
async function updateSheet(req, res) {
  const panelist = await loadPanelist(req, res);
  if (!panelist) return;
  if (!sheetEditor(panelist, panelist.panel)) return res.status(403).json({ error: 'The secretary prepares the score sheet' });
  let sheet;
  try {
    sheet = sheetChanges(panelist.panel, req.body || {});
  } catch (err) {
    return sendError(res, err, 400);
  }
  if (sheet.error) return res.status(sheet.status).json({ error: sheet.error, ...(sheet.code ? { code: sheet.code } : {}) });
  await model.update(panelist.panel.id, sheet.data);
  await prisma.auditLog.create({ data: {
    entityType: 'Vacancy', entityId: panelist.panel.vacancyId, action: `Interview score sheet edited by ${panelistLabel(panelist)}`, performedById: null,
    payload: { criteria: sheet.data.criteria, assessments: sheet.data.assessments }
  } });
  broadcastDashboardEvent('InterviewPanelUpdated', { vacancyId: panelist.panel.vacancyId });
  return view(req, res);
}

// POST / DELETE sheet/lock - the secretary (the chair when there is none) locks or unlocks it.
async function lockSheet(req, res) {
  const panelist = await loadPanelist(req, res);
  if (!panelist) return;
  if (!sheetEditor(panelist, panelist.panel)) return res.status(403).json({ error: 'The secretary locks the score sheet' });
  const result = await setSheetLock(panelist.panel, req.method !== 'DELETE', { byName: panelistLabel(panelist) });
  if (result.status !== 200) return res.status(result.status).json(result.body);
  return view(req, res);
}

// POST open - the chair opens scoring (the same as HR's).
async function openScoring(req, res) {
  const panelist = await loadPanelist(req, res);
  if (!panelist) return;
  if (!panelist.isChair) return res.status(403).json({ error: 'The chair opens scoring' });
  if (panelist.panel.status !== 'Setup') return res.status(409).json({ error: 'Scoring has already been opened' });
  const result = await openScoringFor(req, panelist.panel, { byName: panelistLabel(panelist) });
  if (result.status !== 200) return res.status(result.status).json(result.body);
  return view(req, res);
}


// Once closed (17 Dec 2026) the link opens the report for the member to sign.
// POST /:token/report/sign - they sign it (reportSigningService).
async function signReport(req, res) {
  const panelist = await loadPanelist(req, res, { forSigning: true });
  if (!panelist) return;
  if (!req.signingReport) return res.status(409).json({ error: 'The report is ready to sign once the panel has closed' });
  return signing.signOnLink(req, res, { report: req.signingReport, key: `interview:${panelist.id}`, name: panelist.name, method: verification.methodFor(panelist) });
}

// Handing over their place (17 Dec 2026, services/seatHandoverService.js).
const { handover, requestHandover, withdrawHandover } = require('../services/seatHandoverService').linkHandlers('Interview', (req, res) => loadPanelist(req, res));

module.exports = {
  handover, requestHandover, withdrawHandover,
  signReport, sendCode, verify, signInWithMicrosoft, signOut, view, candidate, scoredOnPaper, enterMarks, confirmMarks, queryMarks, close, file, filePreview, advert,
  updateSheet, lockSheet, openScoring, enterMark
};
