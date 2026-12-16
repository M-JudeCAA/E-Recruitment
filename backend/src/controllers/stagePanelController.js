const prisma = require('../config/db');
const signing = require('../services/reportSigningService');
const rules = require('../services/selectionStageService');
const verification = require('../services/committeeVerificationService');
const accessLog = require('../services/accessLogService');
const { sendMail } = require('../utils/mailer');
const { escapeHtml, formatDay, localDay } = require('../utils/interviewFormat');
const showDate = (d) => formatDay(localDay(d));
const { verifyIdToken, EntraAuthError } = require('../services/entraAuthService');
const { internalFrontendUrl } = require('../config/frontendUrl');
const { broadcastDashboardEvent } = require('../realtime/dashboardSocket');

// Public - a cut-off stage assessor's private link (15 Dec 2026). Signed in
// like an interview panelist (committeeVerificationService, scope 'stage'):
// Microsoft for a UCAA address, an emailed code otherwise. While the stage
// is recording results, the assessor records each candidate's mark (or fit /
// unfit) and submits it; they may change it until the stage closes. They see
// only their own marks - HR sees everyone's and the average.

const SCOPE = 'stage';

async function loadAssessor(req, res, { verified = true, forSigning = false } = {}) {
  const assessor = await prisma.selectionStageAssessor.findUnique({
    where: { token: req.params.token },
    include: { stage: { include: { vacancy: { select: { id: true, jobRef: true, title: true } } } } }
  });
  if (!assessor) { res.status(410).json({ error: 'This link is no longer valid - ask HR for the current one' }); return null; }
  req.committeeMember = { id: assessor.id, name: `${assessor.name} (${assessor.stage.name} assessor)`, email: assessor.email };
  const { stage } = assessor;
  if (assessor.replacedAt && stage.status === 'Recording') { res.status(410).json({ error: `You handed over your place as ${stage.name} assessor on ${showDate(assessor.replacedAt)}. Thank you.`, code: 'SEAT_HANDED_OVER' }); return null; }
  if (stage.status === 'Setup') { res.status(410).json({ error: 'This stage hasn\'t started yet - HR will let you know' }); return null; }
  if (stage.status !== 'Recording') {
    // Closed (or decided): the link opens only the report, for the assessors
    // who sign it (17 Dec 2026) - and the sign-in that gets them there.
    req.signingReport = forSigning || !verified ? await signing.openForSigning('Stage', stage.id, `stage:${assessor.id}`) : null;
    if (!req.signingReport) { res.status(410).json({ error: `The ${stage.name} results are closed. Thank you.` }); return null; }
  }
  if (verified && !verification.isVerified(req, assessor, new Date(), SCOPE)) {
    const method = verification.methodFor(assessor);
    res.status(401).json({
      error: method === 'microsoft' ? 'Sign in with your UCAA Microsoft account to open this page' : 'Enter the code we email you to open this page',
      code: 'VERIFICATION_REQUIRED',
      method,
      signInUrl: method === 'microsoft' ? `${internalFrontendUrl}/stage-panel/${assessor.token}` : null,
      name: assessor.name,
      email: verification.maskEmail(assessor.email),
      vacancy: { jobRef: stage.vacancy?.jobRef, title: stage.vacancy?.title },
      codeSent: Boolean(assessor.codeSentAt && assessor.codeExpiresAt && new Date(assessor.codeExpiresAt) > new Date())
    });
    return null;
  }
  return assessor;
}

const update = (id, data) => prisma.selectionStageAssessor.update({ where: { id }, data });

// The assessors who held this assessor's seat before them (a handover, 17 Dec
// 2026), nearest first - their submitted marks stand in the seat.
async function predecessorsOf(assessor) {
  if (!assessor.replacesId) return [];
  const all = await prisma.selectionStageAssessor.findMany({ where: { stageId: assessor.stageId }, select: { id: true, name: true, replacesId: true } });
  const byId = new Map(all.map((a) => [a.id, a]));
  const chain = [];
  let cur = byId.get(assessor.replacesId);
  while (cur && !chain.some((c) => c.id === cur.id)) { chain.push(cur); cur = cur.replacesId ? byId.get(cur.replacesId) : null; }
  return chain;
}

// The assessor's marks, and the submitted marks of whoever held the seat before them.
async function seatMarks(assessor) {
  const before = await predecessorsOf(assessor);
  const marks = await prisma.selectionStageMark.findMany({ where: { assessorId: { in: [assessor.id, ...before.map((b) => b.id)] } } });
  const nameOf = new Map(before.map((b) => [b.id, b.name]));
  return (applicationId) => {
    const own = marks.find((m) => m.assessorId === assessor.id && m.applicationId === applicationId);
    if (own) return own;
    const earlier = marks.find((m) => m.applicationId === applicationId && m.submittedAt && nameOf.has(m.assessorId));
    return earlier ? { ...earlier, inheritedFrom: nameOf.get(earlier.assessorId) } : null;
  };
}

// --- sign-in (as the interview panel's) ---

async function sendCode(req, res) {
  const assessor = await loadAssessor(req, res, { verified: false });
  if (!assessor) return;
  if (verification.methodFor(assessor) === 'microsoft') return res.status(400).json({ error: 'Sign in with your UCAA Microsoft account instead', code: 'USE_MICROSOFT' });
  const wait = verification.resendWait(assessor);
  if (wait > 0) return res.status(429).json({ error: `A code was sent a moment ago - you can ask for another in ${wait} seconds`, code: 'CODE_RECENTLY_SENT', retryAfter: wait });
  const { code, data } = verification.issueCode(assessor, new Date(), SCOPE);
  await update(assessor.id, data);
  const { stage } = assessor;
  const sent = await sendMail({
    from: 'public',
    to: assessor.email,
    subject: `Your sign-in code for the ${stage.name}`,
    html: `<p>Dear ${escapeHtml(assessor.name)},</p>
<p>Your code to open the ${escapeHtml(stage.name)} page for <strong>${escapeHtml(stage.vacancy?.jobRef || '')} ${escapeHtml(stage.vacancy?.title || '')}</strong> is:</p>
<p style="font-size:28px;font-weight:700;letter-spacing:6px;margin:12px 0">${code}</p>
<p>It works for ${verification.CODE_MINUTES === 1 ? '1 minute' : `${verification.CODE_MINUTES} minutes`}, so enter it straight away. If you didn't ask for it, ignore this email and let HR know.</p>
<p>UCAA Human Resources</p>`
  }).catch(() => null);
  if (!sent) return res.status(502).json({ error: 'We could not send the code just now - please try again in a minute, or contact HR', code: 'CODE_NOT_SENT' });
  res.json({ message: `We have emailed a code to ${verification.maskEmail(assessor.email)}.`, email: verification.maskEmail(assessor.email), minutes: verification.CODE_MINUTES });
}

async function signInWithMicrosoft(req, res) {
  const assessor = await loadAssessor(req, res, { verified: false });
  if (!assessor) return;
  if (verification.methodFor(assessor) !== 'microsoft') return res.status(400).json({ error: 'This link signs in with an emailed code', code: 'USE_CODE' });
  let identity;
  try {
    identity = await verifyIdToken(req.body?.idToken, 'candidate');
  } catch (err) {
    if (err instanceof EntraAuthError) return res.status(err.status).json({ error: err.message });
    throw err;
  }
  if (identity.email !== String(assessor.email).trim().toLowerCase()) {
    return res.status(403).json({
      error: `This link is for ${verification.maskEmail(assessor.email)} - sign in with that Microsoft account (you signed in as ${identity.email})`,
      code: 'WRONG_ACCOUNT'
    });
  }
  await update(assessor.id, { verifiedAt: new Date() });
  verification.setSession(req, res, assessor, new Date(), SCOPE);
  res.json({ message: 'Signed in.' });
}

async function verify(req, res) {
  const assessor = await loadAssessor(req, res, { verified: false });
  if (!assessor) return;
  if (verification.methodFor(assessor) === 'microsoft') return res.status(400).json({ error: 'Sign in with your UCAA Microsoft account instead', code: 'USE_MICROSOFT' });
  const result = verification.checkCode(assessor, req.body?.code, new Date(), SCOPE);
  if (!result.ok) {
    if (result.reason === 'wrong') {
      await update(assessor.id, { codeAttempts: { increment: 1 } });
      return res.status(400).json({
        error: result.attemptsLeft > 0 ? `That code is not right - ${result.attemptsLeft} attempt${result.attemptsLeft === 1 ? '' : 's'} left` : 'That code is not right. Ask for a new code.',
        code: 'CODE_WRONG', attemptsLeft: result.attemptsLeft
      });
    }
    const message = { none: 'Ask for a code first', expired: 'That code has expired - ask for a new one', locked: 'Too many wrong attempts - ask for a new code' }[result.reason];
    return res.status(400).json({ error: message, code: `CODE_${result.reason.toUpperCase()}` });
  }
  await update(assessor.id, { codeHash: null, codeExpiresAt: null, codeAttempts: 0, verifiedAt: new Date() });
  verification.setSession(req, res, assessor, new Date(), SCOPE);
  res.json({ message: 'Signed in.' });
}

async function signOut(req, res) {
  const assessor = await loadAssessor(req, res, { verified: false });
  if (!assessor) return;
  verification.clearSession(req, res, assessor, SCOPE);
  res.json({ message: 'Signed out.' });
}

// --- recording ---

// GET - the candidates at the stage and the assessor's own marks.
async function view(req, res) {
  const assessor = await loadAssessor(req, res, { forSigning: true });
  if (!assessor) return;
  if (req.signingReport) {
    return res.json(signing.closedView({ name: assessor.name, vacancy: assessor.stage.vacancy, report: req.signingReport, key: `stage:${assessor.id}` }));
  }
  const { stage } = assessor;
  const [results, markOf] = await Promise.all([
    prisma.selectionStageResult.findMany({
      where: { stageId: stage.id },
      include: { application: { select: { id: true, vacancyId: true, candidateId: true, candidate: { select: { fullName: true } } } } },
      orderBy: { id: 'asc' }
    }),
    seatMarks(assessor)
  ]);
  await accessLog.record(req, {
    action: `Viewed the candidates (${stage.name} assessor)`, vacancyId: stage.vacancyId,
    candidateIds: results.map((r) => r.application.candidateId), committeeMember: req.committeeMember
  });
  res.json({
    name: assessor.name,
    stage: { id: stage.id, name: stage.name, kind: stage.kind, ruleText: rules.ruleText(stage), scheduledAt: stage.scheduledAt, venue: stage.venue, reopened: stage.reopenedAt ? { at: stage.reopenedAt, reason: stage.reopenReason } : null },
    vacancy: stage.vacancy,
    candidates: results.map((r) => {
      const m = markOf(r.applicationId);
      // Recorded by the assessor whose place this one took - it stands, but an
      // assessor sees only their own results, so not what it was.
      const own = m && !m.inheritedFrom ? m : null;
      return {
        applicationId: r.applicationId, candidateName: r.application.candidate.fullName, absent: r.absent,
        mark: own?.mark ?? null, fit: own?.fit ?? null, comment: own?.comment ?? null, submitted: Boolean(m?.submittedAt),
        inheritedFrom: m?.inheritedFrom || null
      };
    })
  });
}

// PUT candidates/:applicationId { mark | fit, comment, submit } - saves the
// assessor's mark for a candidate; submit: true counts it. A submitted mark
// can be changed (and submitted again) until the stage closes.
async function saveMark(req, res) {
  const assessor = await loadAssessor(req, res);
  if (!assessor) return;
  const { stage } = assessor;
  const applicationId = Number(req.params.applicationId);
  const result = await prisma.selectionStageResult.findUnique({ where: { stageId_applicationId: { stageId: stage.id, applicationId } } });
  if (!result) return res.status(404).json({ error: 'That candidate is not at this stage' });
  if (result.absent) return res.status(422).json({ error: 'HR has marked this candidate absent' });
  const earlier = (await seatMarks(assessor))(applicationId);
  if (earlier?.inheritedFrom) {
    return res.status(409).json({ error: `${earlier.inheritedFrom}, whose place you took, already recorded this candidate - their result stands`, code: 'SEAT_ALREADY_SCORED' });
  }
  const body = req.body || {};
  const data = { comment: typeof body.comment === 'string' ? body.comment.trim().slice(0, 2000) || null : undefined };
  if (stage.kind === 'FitUnfit') {
    const fit = rules.readFit(body.fit);
    if (fit == null && body.submit) return res.status(400).json({ error: 'Say whether the candidate is fit or unfit' });
    data.fit = fit;
  } else {
    const mark = rules.readMark(body.mark);
    if (mark == null && (body.submit || (body.mark !== '' && body.mark != null))) return res.status(400).json({ error: 'The mark must be a number from 0 to 100' });
    data.mark = mark;
  }
  data.submittedAt = body.submit ? new Date() : null;
  await prisma.selectionStageMark.upsert({
    where: { assessorId_applicationId: { assessorId: assessor.id, applicationId } },
    create: { stageId: stage.id, assessorId: assessor.id, applicationId, ...data },
    update: data
  });
  if (body.submit) {
    await prisma.auditLog.create({ data: {
      entityType: 'Application', entityId: applicationId, action: `${stage.name} result submitted by ${assessor.name} (assessor)`, performedById: null,
      payload: { mark: data.mark ?? null, fit: data.fit ?? null }
    } });
  }
  broadcastDashboardEvent('SelectionStagesUpdated', { vacancyId: stage.vacancyId });
  return view(req, res);
}


// Once closed (17 Dec 2026) the link opens the report for the member to sign.
// POST /:token/report/sign - they sign it (reportSigningService).
async function signReport(req, res) {
  const assessor = await loadAssessor(req, res, { forSigning: true });
  if (!assessor) return;
  if (!req.signingReport) return res.status(409).json({ error: 'The report is ready to sign once the stage has closed' });
  return signing.signOnLink(req, res, { report: req.signingReport, key: `stage:${assessor.id}`, name: assessor.name, method: verification.methodFor(assessor) });
}

// Handing over their place (17 Dec 2026, services/seatHandoverService.js).
const { handover, requestHandover, withdrawHandover } = require('../services/seatHandoverService').linkHandlers('Stage', (req, res) => loadAssessor(req, res));

module.exports = { handover, requestHandover, withdrawHandover, signReport, sendCode, verify, signInWithMicrosoft, signOut, view, saveMark };
