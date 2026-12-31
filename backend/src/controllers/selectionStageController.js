const crypto = require('crypto');
const { splitSeats, seatHolders } = require('../utils/seats');
const fs = require('fs');
const prisma = require('../config/db');
const signing = require('../services/reportSigningService');
const documents = require('../services/documentService');
const rules = require('../services/selectionStageService');
const auditService = require('../services/auditService');
const verification = require('../services/committeeVerificationService');
const conflictOfInterest = require('../services/conflictOfInterestService');
const excoDecisions = require('../services/excoDecisionService');
const vacancyModel = require('../models/vacancyModel');
const approvalNotices = require('../services/approvalNotificationService');
const { notifyCandidate } = require('../services/candidateNotificationService');
const { sendMail } = require('../utils/mailer');
const { frontendUrl, internalFrontendUrl } = require('../config/frontendUrl');
const { externalSiteOpen } = require('../config/externalSite');
const { validateEmail } = require('../utils/validators');
const { escapeHtml, formatWhen } = require('../utils/interviewFormat');
const { sendError } = require('../utils/errorResponse');
const { broadcastDashboardEvent } = require('../realtime/dashboardSocket');
const { fileUrl } = require('../middleware/upload');
const { removeUploads } = require('../utils/uploadFiles');
const { parseDeadline } = require('../utils/vacancyValidation');

// Cut-off stages, HR's side (15 Dec 2026; rules in selectionStageService).
// Between EXCO's approval of the interview shortlist and the interviews, a
// vacancy can have stages - a written test, a practical, a medical - that
// only those who pass go on from. One at a time, in order:
//   Setup     HR names the stage, how it is marked and recorded, and its
//             cut-off; for a panel stage, the assessors.
//   Recording HR invites the candidates still in the pool (each told the
//             date and venue; assessors emailed their links); the results
//             are recorded - by HR from the signed sheet, or by the
//             assessors on their links (stagePanelController).
//   Closed    HR closes it: each candidate's outcome by the rule. Nobody is
//             told. HR prints the stage's report for EXCO.
//   Decided   EXCO's decision recorded (ExcoDecision report Stage): those
//             who failed or were struck off are rejected, their thank-you
//             held until the job is closed (heldRegretService). EXCO may
//             send the results back (ReopenStage) or end the recruitment.
// Interviews are booked once every stage is Decided (interviewController).

const discard = (file) => { if (file?.path) fs.promises.rm(file.path, { force: true }).catch(() => {}); };
const newToken = () => crypto.randomBytes(32).toString('hex');
const hrName = (req) => `${req.user.name || 'HR'} (HR)`;

// Candidates still in the running for the stages: EXCO approved them for
// interview and nobody has rejected them since.
const poolWhere = (vacancyId) => ({ vacancyId, status: 'Shortlisted', excoApprovalId: { not: null } });

// assessors: who holds a seat now; formerAssessors: who handed theirs over (utils/seats.js).
const seatHandovers = require('../services/seatHandoverService');
const { internalDomains } = require('../services/entraAuthService');
const withSeats = (stage) => splitSeats(stage, 'assessors', 'formerAssessors');

const STAGE_INCLUDE = {
  assessors: { orderBy: { id: 'asc' } },
  results: { include: { application: { select: { id: true, status: true, candidateId: true, candidate: { select: { fullName: true } } } } } },
  marks: true
};

function parseId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

async function audit(vacancyId, action, req, payload = {}) {
  await prisma.auditLog.create({ data: { entityType: 'Vacancy', entityId: vacancyId, action, performedById: req.user?.id ?? null, payload } });
}

// On Internal Careers for an assessor who signs in with Microsoft and for
// everyone while the public site is closed (as the interview panel's links).
function linkFor(assessor) {
  const internal = !externalSiteOpen() || verification.methodFor(assessor) === 'microsoft';
  return `${internal ? internalFrontendUrl : frontendUrl}/stage-panel/${assessor.token}`;
}

/** Emails an assessor their private link. Never throws. */
async function emailAssessor(assessor, stage, vacancy, { reopenReason, signReport, signReminder } = {}) {
  const job = `<strong>${escapeHtml(vacancy.jobRef)} ${escapeHtml(vacancy.title)}</strong>`;
  const what = stage.kind === 'FitUnfit' ? 'whether each candidate is fit or unfit' : 'each candidate\'s mark out of 100';
  // The report to sign once the stage has closed (17 Dec 2026).
  if (signReport || signReminder) {
    return sendMail({
      from: 'public',
      to: assessor.email,
      subject: `${stage.name} report to sign - ${vacancy.jobRef} ${vacancy.title}`,
      html: `<p>Dear ${escapeHtml(assessor.name)},</p>
${signing.signRequest(escapeHtml(stage.name), job, { reminder: Boolean(signReminder) })}
<p>Your private link (please don't share it): <a href="${linkFor(assessor)}">${linkFor(assessor)}</a></p>
<p>UCAA Human Resources</p>`
    }).catch((err) => console.error(`Stage report request to ${assessor.email} failed:`, err.message));
  }
  await sendMail({
    from: 'public',
    to: assessor.email,
    subject: `${stage.name} - ${vacancy.jobRef} ${vacancy.title}`,
    html: `<p>Dear ${escapeHtml(assessor.name)},</p>
<p>${reopenReason
    ? `EXCO has asked for the results of the ${escapeHtml(stage.name)} for ${job} to be looked at again: "${escapeHtml(reopenReason)}". Your link is open again and you can change what you submitted.`
    : `You have been asked to assess the candidates at the ${escapeHtml(stage.name)} for ${job}${stage.scheduledAt ? `, on ${escapeHtml(formatWhen(stage.scheduledAt))}` : ''}${stage.venue ? ` at ${escapeHtml(stage.venue)}` : ''}.`}</p>
<p>Please record ${what} through your private link, and submit each one. ${verification.methodFor(assessor) === 'microsoft' ? 'You sign in with your UCAA Microsoft account.' : 'You sign in with a code we email you when you open it.'}</p>
<p>Your private link (please don't share it): <a href="${linkFor(assessor)}">${linkFor(assessor)}</a></p>
<p>UCAA Human Resources</p>`
  }).catch((err) => console.error(`Stage link to ${assessor.email} failed:`, err.message));
}

/** The stage's rows as HR sees them, with the live result of a panel stage. */
function present(stage) {
  const assessorCount = stage.assessors.length;
  const results = stage.results.map((r) => {
    const live = stage.recordedBy === 'Panel' && !r.absent
      ? rules.panelResult(stage, stage.marks.filter((m) => m.applicationId === r.applicationId), assessorCount)
      : null;
    return {
      applicationId: r.applicationId, candidateId: r.application.candidateId, candidateName: r.application.candidate.fullName, applicationStatus: r.application.status,
      mark: live ? live.mark : r.mark, fit: live ? live.fit : r.fit, absent: r.absent,
      submitted: live ? live.submitted : null, done: live ? live.done : rules.hasResult(stage, r),
      sheetUrl: r.sheetUrl, sheetName: r.sheetName, recordedBy: r.recordedBy, recordedAt: r.recordedAt, outcome: r.outcome
    };
  });
  const { ranks } = rules.outcomes(stage, results);
  results.forEach((r) => { r.rank = ranks.get(r.applicationId) ?? null; });
  results.sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999) || a.candidateName.localeCompare(b.candidateName));
  const { marks, formerAssessors, ...rest } = stage;
  // A substitute's count includes what the assessor before them in the seat submitted.
  const holders = seatHolders(stage.assessors, formerAssessors || []);
  return {
    ...rest,
    // Assessors who handed over their place (17 Dec 2026) - their submitted marks still count.
    formerAssessors: seatHandovers.formerSeats(formerAssessors).map((a) => ({
      ...a, submitted: marks.filter((m) => m.assessorId === a.id && m.submittedAt).length
    })),
    ruleText: rules.ruleText(stage),
    assessors: stage.assessors.map((a) => ({
      id: a.id, name: a.name, email: a.email, verifiedAt: a.verifiedAt,
      submitted: marks.filter((m) => (holders.get(m.assessorId) ?? m.assessorId) === a.id && m.submittedAt).length,
      tookOverFrom: a.replacesId ? (formerAssessors || []).find((f) => f.id === a.replacesId)?.name ?? null : null
    })),
    results,
    passed: results.filter((r) => r.outcome === 'Pass').length
  };
}

async function loadStages(vacancyId) {
  return ((await prisma.selectionStage.findMany({ where: { vacancyId }, orderBy: { position: 'asc' }, include: STAGE_INCLUDE })) || []).map(withSeats);
}

async function loadStage(req, res, allowed) {
  const id = parseId(req.params.stageId);
  const stage = id ? withSeats(await prisma.selectionStage.findUnique({ where: { id }, include: STAGE_INCLUDE })) : null;
  if (!stage) { res.status(404).json({ error: 'Stage not found' }); return null; }
  if (allowed && !allowed.includes(stage.status)) {
    res.status(422).json({ error: `Not possible while the stage is ${{ Setup: 'being set up', Recording: 'recording results', Closed: 'closed', Decided: 'decided by EXCO' }[stage.status]}`, code: 'STAGE_STATUS' });
    return null;
  }
  return stage;
}

// Results rows for everyone in the pool (a later EXCO approval may add some).
async function attachPool(stage) {
  const pool = await prisma.application.findMany({ where: poolWhere(stage.vacancyId), select: { id: true } });
  if (pool.length) {
    await prisma.selectionStageResult.createMany({ data: pool.map((a) => ({ stageId: stage.id, applicationId: a.id })), skipDuplicates: true });
  }
}

async function interviewsBooked(vacancyId) {
  return (await prisma.interviewRound.count({ where: { application: { vacancyId }, status: { not: 'Cancelled' } } })) > 0;
}

// GET /vacancies/:vacancyId - the vacancy's stages.
async function list(req, res) {
  const vacancyId = parseId(req.params.vacancyId);
  if (!vacancyId) return res.status(400).json({ error: 'Invalid vacancy id' });
  let stages = await loadStages(vacancyId);
  const recording = stages.filter((s) => s.status === 'Recording');
  if (recording.length) {
    for (const s of recording) await attachPool(s);
    stages = await loadStages(vacancyId);
  }
  const [poolCount, decided, booked] = await Promise.all([
    prisma.application.count({ where: poolWhere(vacancyId) }),
    prisma.excoShortlistApproval.count({ where: { vacancyId } }),
    interviewsBooked(vacancyId)
  ]);
  const history = await excoDecisions.history(vacancyId, 'Stage');
  const handovers = await Promise.all(stages.map((s) => seatHandovers.forSource('Stage', s.id)));
  res.json({
    stages: stages.map((s, i) => ({ ...present(s), excoDecisions: history.filter((d) => d.stageId === s.id), handovers: handovers[i] })),
    poolCount,
    // UCAA's email domains - a substitute from elsewhere needs a reason (seat handovers).
    internalDomains: internalDomains(),
    excoShortlistDecided: decided > 0,
    interviewsBooked: booked,
    canAdd: !booked && stages.length < rules.MAX_STAGES,
    maxStages: rules.MAX_STAGES
  });
}

// POST /vacancies/:vacancyId - adds a stage at the end (Senior HR Officer+).
async function create(req, res) {
  const vacancyId = parseId(req.params.vacancyId);
  if (!vacancyId) return res.status(400).json({ error: 'Invalid vacancy id' });
  const vacancy = await vacancyModel.findById(vacancyId);
  if (!vacancy) return res.status(404).json({ error: 'Vacancy not found' });
  if (await interviewsBooked(vacancyId)) {
    return res.status(409).json({ error: 'Interviews are already booked - cut-off stages come before the interviews', code: 'INTERVIEWS_BOOKED' });
  }
  const existing = await prisma.selectionStage.findMany({ where: { vacancyId }, select: { position: true }, orderBy: { position: 'desc' } });
  if (existing.length >= rules.MAX_STAGES) return res.status(422).json({ error: `A vacancy can have at most ${rules.MAX_STAGES} cut-off stages` });
  let data;
  try {
    data = rules.normalizeStage(req.body);
  } catch (err) {
    return sendError(res, err, 400);
  }
  try {
    await prisma.selectionStage.create({ data: { ...data, vacancyId, position: (existing[0]?.position || 0) + 1, createdById: req.user.id } });
  } catch (err) {
    if (err.code === 'P2002') return res.status(409).json({ error: 'Another stage was added meanwhile - reload and try again' });
    throw err;
  }
  await audit(vacancyId, `Cut-off stage added: ${data.name}`, req, data);
  broadcastDashboardEvent('SelectionStagesUpdated', { vacancyId });
  return list({ ...req, params: { vacancyId: String(vacancyId) } }, res);
}

// PATCH /:stageId - changes a stage still being set up.
async function update(req, res) {
  const stage = await loadStage(req, res, ['Setup']);
  if (!stage) return;
  let data;
  try {
    data = rules.normalizeStage(req.body, stage);
  } catch (err) {
    return sendError(res, err, 400);
  }
  await prisma.selectionStage.update({ where: { id: stage.id }, data });
  await audit(stage.vacancyId, `Cut-off stage changed: ${data.name}`, req, data);
  broadcastDashboardEvent('SelectionStagesUpdated', { vacancyId: stage.vacancyId });
  return list({ ...req, params: { vacancyId: String(stage.vacancyId) } }, res);
}

// DELETE /:stageId - removes a stage still being set up; the later ones move up.
async function remove(req, res) {
  const stage = await loadStage(req, res, ['Setup']);
  if (!stage) return;
  await prisma.$transaction(async (tx) => {
    await tx.selectionStage.delete({ where: { id: stage.id } });
    const later = await tx.selectionStage.findMany({ where: { vacancyId: stage.vacancyId, position: { gt: stage.position } }, orderBy: { position: 'asc' } });
    for (const s of later) await tx.selectionStage.update({ where: { id: s.id }, data: { position: s.position - 1 } });
  });
  await audit(stage.vacancyId, `Cut-off stage removed: ${stage.name}`, req);
  broadcastDashboardEvent('SelectionStagesUpdated', { vacancyId: stage.vacancyId });
  return list({ ...req, params: { vacancyId: String(stage.vacancyId) } }, res);
}

// POST /:stageId/assessors { name, email } - a panel stage's assessor.
async function addAssessor(req, res) {
  const stage = await loadStage(req, res, ['Setup', 'Recording']);
  if (!stage) return;
  if (stage.recordedBy !== 'Panel') return res.status(422).json({ error: 'HR records this stage\'s results - it has no assessors' });
  const name = String(req.body?.name || '').trim().slice(0, 191);
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (name.length < 2) return res.status(400).json({ error: 'Give the assessor\'s name' });
  if (!validateEmail(email)) return res.status(400).json({ error: 'Give a valid email address' });
  const applicant = await conflictOfInterest.applicantAmong(stage.vacancyId, [{ name, email }]);
  if (applicant) return res.status(422).json({ error: `${name} applied for this vacancy and can't assess its candidates`, code: 'ASSESSOR_IS_APPLICANT' });
  let assessor;
  try {
    assessor = await prisma.selectionStageAssessor.create({ data: { stageId: stage.id, name, email, token: newToken() } });
  } catch (err) {
    if (err.code === 'P2002') return res.status(409).json({ error: 'That person is already an assessor for this stage' });
    throw err;
  }
  await audit(stage.vacancyId, `Assessor added to ${stage.name}: ${name}`, req, { email });
  if (stage.status === 'Recording') await emailAssessor(assessor, stage, await vacancyModel.findById(stage.vacancyId));
  return list({ ...req, params: { vacancyId: String(stage.vacancyId) } }, res);
}

// DELETE /:stageId/assessors/:assessorId - only before they have submitted anything.
async function removeAssessor(req, res) {
  const stage = await loadStage(req, res, ['Setup', 'Recording']);
  if (!stage) return;
  const assessor = stage.assessors.find((a) => a.id === Number(req.params.assessorId));
  if (!assessor) return res.status(404).json({ error: 'Assessor not found' });
  if (stage.marks.some((m) => m.assessorId === assessor.id && m.submittedAt)) {
    return res.status(409).json({ error: `${assessor.name} has already submitted results - they can't be removed now` });
  }
  await prisma.selectionStageAssessor.delete({ where: { id: assessor.id } });
  await audit(stage.vacancyId, `Assessor removed from ${stage.name}: ${assessor.name}`, req);
  return list({ ...req, params: { vacancyId: String(stage.vacancyId) } }, res);
}

// POST /:stageId/assessors/:assessorId/link - a new link (the old one stops working).
async function reissueLink(req, res) {
  const stage = await loadStage(req, res, ['Recording']);
  if (!stage) return;
  const assessor = stage.assessors.find((a) => a.id === Number(req.params.assessorId));
  if (!assessor) return res.status(404).json({ error: 'Assessor not found' });
  const fresh = await prisma.selectionStageAssessor.update({ where: { id: assessor.id }, data: { token: newToken(), codeHash: null, codeExpiresAt: null, codeAttempts: 0 } });
  await emailAssessor(fresh, stage, await vacancyModel.findById(stage.vacancyId));
  await audit(stage.vacancyId, `New link sent to ${assessor.name} (${stage.name})`, req);
  return list({ ...req, params: { vacancyId: String(stage.vacancyId) } }, res);
}

// POST /:stageId/invite { scheduledAt, venue, instructions } - invites the
// candidates still in the pool, emails the assessors, and opens recording.
async function invite(req, res) {
  const stage = await loadStage(req, res, ['Setup']);
  if (!stage) return;
  const vacancy = await vacancyModel.findById(stage.vacancyId);
  if (!(await prisma.excoShortlistApproval.count({ where: { vacancyId: stage.vacancyId } }))) {
    return res.status(409).json({ error: 'Record EXCO’s decision on the interview shortlist first - the stages follow it', code: 'EXCO_SHORTLIST_DECISION_REQUIRED' });
  }
  const before = await prisma.selectionStage.count({ where: { vacancyId: stage.vacancyId, position: { lt: stage.position }, status: { not: 'Decided' } } });
  if (before) return res.status(409).json({ error: 'The stage before this one is still waiting for EXCO’s decision', code: 'PREVIOUS_STAGE_NOT_DECIDED' });
  if (stage.recordedBy === 'Panel' && stage.assessors.length < rules.MIN_ASSESSORS) {
    return res.status(422).json({ error: 'Add the assessors who will record the results first', code: 'NO_ASSESSORS' });
  }
  // A form's "YYYY-MM-DDTHH:mm" is Kampala time (APP_TIMEZONE), as deadlines are.
  const scheduledAt = req.body?.scheduledAt ? parseDeadline(String(req.body.scheduledAt)) : null;
  if (!scheduledAt || Number.isNaN(scheduledAt.getTime())) return res.status(400).json({ error: 'Give the date and time of the stage' });
  const venue = String(req.body?.venue || '').trim().slice(0, 191);
  if (venue.length < 2) return res.status(400).json({ error: 'Give the venue' });
  const instructions = String(req.body?.instructions || '').trim().slice(0, 4000) || null;
  const pool = await prisma.application.findMany({ where: poolWhere(stage.vacancyId), select: { id: true, candidateId: true } });
  if (!pool.length) return res.status(422).json({ error: 'Nobody is left in the running to invite', code: 'NOBODY_TO_INVITE' });
  const now = new Date();
  const moved = await prisma.$transaction(async (tx) => {
    const m = await tx.selectionStage.updateMany({
      where: { id: stage.id, status: 'Setup' },
      data: { status: 'Recording', scheduledAt, venue, instructions, invitedAt: now, invitedById: req.user.id }
    });
    if (m.count === 0) return false;
    await tx.selectionStageResult.createMany({ data: pool.map((a) => ({ stageId: stage.id, applicationId: a.id })), skipDuplicates: true });
    return true;
  });
  if (!moved) return res.status(409).json({ error: 'The stage changed meanwhile - reload and try again' });
  const when = formatWhen(scheduledAt);
  for (const a of pool) {
    await notifyCandidate(a.candidateId, 'StageInvitation',
      `You are invited to the ${stage.name} for the position of ${vacancy.title}, on ${when} at ${venue}.${instructions ? ` ${instructions}` : ''} Please contact HR if you can't attend.`)
      .catch((err) => console.error(`Stage invitation to candidate ${a.candidateId} failed:`, err.message));
  }
  for (const assessor of stage.assessors) await emailAssessor(assessor, { ...stage, scheduledAt, venue }, vacancy);
  await audit(stage.vacancyId, `Candidates invited to ${stage.name}`, req, { scheduledAt, venue, invited: pool.map((a) => a.id) });
  broadcastDashboardEvent('SelectionStagesUpdated', { vacancyId: stage.vacancyId });
  return list({ ...req, params: { vacancyId: String(stage.vacancyId) } }, res);
}

// PUT /:stageId/results/:applicationId (multipart: mark | fit, absent,
// sheet) - HR records a candidate's result from the signed sheet (required
// the first time), or marks them absent (any stage).
async function recordResult(req, res) {
  const stage = await loadStage(req, res, ['Recording']).catch((err) => { discard(req.file); throw err; });
  if (!stage) { discard(req.file); return; }
  try {
    const applicationId = Number(req.params.applicationId);
    const row = stage.results.find((r) => r.applicationId === applicationId);
    if (!row) { discard(req.file); return res.status(404).json({ error: 'That candidate is not at this stage' }); }
    const absent = req.body?.absent === true || req.body?.absent === 'true';
    const now = new Date();
    let data;
    if (absent) {
      data = { absent: true, mark: null, fit: null };
    } else {
      if (stage.recordedBy === 'Panel') { discard(req.file); return res.status(422).json({ error: 'The assessors record this stage\'s results on their links' }); }
      if (stage.kind === 'FitUnfit') {
        const fit = rules.readFit(req.body?.fit);
        if (fit == null) { discard(req.file); return res.status(400).json({ error: 'Say whether the candidate is fit or unfit' }); }
        data = { fit, mark: null, absent: false };
      } else {
        const mark = rules.readMark(req.body?.mark);
        if (mark == null) { discard(req.file); return res.status(400).json({ error: 'The mark must be a number from 0 to 100' }); }
        data = { mark, fit: null, absent: false };
      }
      if (!req.file && !row.sheetUrl) { return res.status(400).json({ error: `Attach the signed ${stage.name} result sheet`, code: 'SHEET_REQUIRED' }); }
    }
    if (req.file) Object.assign(data, { sheetUrl: fileUrl(req.file), sheetName: String(req.file.originalname || 'result-sheet').slice(0, 190) });
    Object.assign(data, { recordedBy: hrName(req), recordedById: req.user.id, recordedAt: now });
    await prisma.selectionStageResult.update({ where: { id: row.id }, data });
    if (req.file && row.sheetUrl) await removeUploads(row.sheetUrl);
    await auditService.record({
      entityType: 'Application', entityId: applicationId, actor: auditService.actorFrom(req),
      action: `${stage.name} result ${rules.hasResult(stage, row) ? 'corrected' : 'recorded'}`,
      before: { mark: row.mark, fit: row.fit, absent: row.absent }, after: { mark: data.mark, fit: data.fit, absent: data.absent }, fields: ['mark', 'fit', 'absent']
    });
    broadcastDashboardEvent('SelectionStagesUpdated', { vacancyId: stage.vacancyId });
    return list({ ...req, params: { vacancyId: String(stage.vacancyId) } }, res);
  } catch (err) {
    discard(req.file);
    throw err;
  }
}

// PUT /:stageId/report (multipart document) - a report on the stage HR
// attaches (the examiner's, the medical board's; 31 Dec 2026), once results
// are being recorded and until EXCO has decided on the stage. A new one
// replaces it; each is audited on the vacancy.
async function attachReport(req, res) {
  const stage = await loadStage(req, res, ['Recording', 'Closed']).catch((err) => { discard(req.file); throw err; });
  if (!stage) { discard(req.file); return; }
  if (!req.file) return res.status(400).json({ error: 'Attach the report', code: 'REPORT_REQUIRED' });
  const name = String(req.file.originalname || 'stage-report').slice(0, 190);
  const moved = await prisma.selectionStage.updateMany({
    where: { id: stage.id, status: { in: ['Recording', 'Closed'] } },
    data: { reportUrl: fileUrl(req.file), reportName: name, reportUploadedAt: new Date(), reportUploadedById: req.user.id }
  });
  if (moved.count === 0) { discard(req.file); return res.status(409).json({ error: 'The stage changed meanwhile - reload and try again' }); }
  if (stage.reportUrl) await removeUploads(stage.reportUrl);
  await audit(stage.vacancyId, `${stage.name} report ${stage.reportUrl ? 'replaced' : 'attached'}: ${name}`, req);
  broadcastDashboardEvent('SelectionStagesUpdated', { vacancyId: stage.vacancyId });
  return list({ ...req, params: { vacancyId: String(stage.vacancyId) } }, res);
}

// POST /:stageId/close - every candidate's result in: the outcomes by the
// stage's rule. Nobody is told; EXCO decides on the stage's report.
async function close(req, res) {
  const stage = await loadStage(req, res, ['Recording']);
  if (!stage) return;
  await attachPool(stage);
  const fresh = withSeats(await prisma.selectionStage.findUnique({ where: { id: stage.id }, include: STAGE_INCLUDE }));
  const view = present(fresh);
  const missing = view.results.filter((r) => !r.absent && (stage.recordedBy === 'Panel' ? !r.done : !rules.hasResult(stage, r)));
  if (missing.length) {
    return res.status(422).json({
      error: `${stage.recordedBy === 'Panel' ? 'Not every assessor has submitted for' : 'No result yet for'}: ${missing.map((r) => r.candidateName).join(', ')}. Record them, or mark them absent.`,
      code: 'STAGE_NOT_READY', missing: missing.map((r) => r.candidateName)
    });
  }
  const { result } = rules.outcomes(stage, view.results);
  const now = new Date();
  const ok = await prisma.$transaction(async (tx) => {
    const moved = await tx.selectionStage.updateMany({ where: { id: stage.id, status: 'Recording' }, data: { status: 'Closed', closedAt: now, closedById: req.user.id } });
    if (moved.count === 0) return false;
    for (const r of view.results) {
      await tx.selectionStageResult.update({
        where: { stageId_applicationId: { stageId: stage.id, applicationId: r.applicationId } },
        data: { outcome: result.get(r.applicationId), ...(stage.recordedBy === 'Panel' && !r.absent ? { mark: r.mark, fit: r.fit, recordedBy: 'Assessors (average)', recordedAt: now } : {}) }
      });
    }
    return true;
  });
  if (!ok) return res.status(409).json({ error: 'The stage changed meanwhile - reload and try again' });
  const passed = [...result.values()].filter((o) => o === 'Pass').length;
  await audit(stage.vacancyId, `${stage.name} closed: ${passed} of ${view.results.length} passed`, req, {
    results: view.results.map((r) => ({ applicationId: r.applicationId, mark: r.mark, fit: r.fit, absent: r.absent, outcome: result.get(r.applicationId) }))
  });
  // A stage recorded by assessors: its report is frozen and each of them
  // asked to sign it (17 Dec 2026).
  const vacancy = await vacancyModel.findById(stage.vacancyId);
  if (stage.recordedBy === 'Panel') {
    await signing.afterClose({
      kind: 'Stage', sourceId: stage.id, vacancyId: stage.vacancyId,
      make: () => documents.stageReport(stage.id),
      people: new Map([...(stage.assessors || []), ...(stage.formerAssessors || [])].map((a) => [`stage:${a.id}`, a])),
      email: (a) => emailAssessor(a, stage, vacancy, { signReport: true })
    });
  }
  // The report is the DHRA's to present to EXCO (an Inbox item for Directors).
  await approvalNotices.notifyApprovers('presentStageReport', {
    taskId: stage.id,
    vacancyId: stage.vacancyId,
    message: `The ${stage.name} for ${approvalNotices.vacancyName(vacancy)} has closed: ${passed} of ${view.results.length} passed. `
      + "Its report is ready for you to present to EXCO. HR records EXCO's decision with the final report and EXCO's minute."
  });
  broadcastDashboardEvent('SelectionStagesUpdated', { vacancyId: stage.vacancyId });
  return list({ ...req, params: { vacancyId: String(stage.vacancyId) } }, res);
}

// POST /:stageId/exco-decision (multipart: document, decision, struckOff,
// comments, nextStep ReopenStage | EndRecruitment, excoReference, decidedOn)
// - EXCO's decision on the stage's report. Approved (with or without some
// passes struck off): everyone who failed or was struck off is rejected, the
// thank-you held until the job is closed, and the next stage - or the
// interviews - can follow.
async function decideExco(req, res) {
  const stage = await loadStage(req, res, ['Closed']).catch((err) => { discard(req.file); throw err; });
  if (!stage) { discard(req.file); return; }
  let input;
  let doc;
  try {
    input = excoDecisions.parse('Stage', req.body);
    doc = await excoDecisions.evidence(req, input);
  } catch (err) {
    discard(req.file);
    return sendError(res, err, 400);
  }
  const vacancy = await vacancyModel.findById(stage.vacancyId);
  const base = {
    vacancyId: stage.vacancyId, report: 'Stage', stageId: stage.id, decision: input.decision, excoReference: input.excoReference, decidedOn: input.decidedOn,
    comments: input.comments, nextStep: input.nextStep, ...doc, recordedById: req.user.id
  };
  const params = { ...req, params: { vacancyId: String(stage.vacancyId) } };

  if (input.decision === 'Rejected') {
    if (input.nextStep === 'EndRecruitment') {
      try {
        await excoDecisions.assertCanEnd(vacancy);
      } catch (err) {
        discard(req.file);
        return sendError(res, err, 400);
      }
      await excoDecisions.record(prisma, base);
      try {
        await excoDecisions.endRecruitment(vacancy, `EXCO rejected the ${stage.name} report${input.excoReference ? ` (${input.excoReference})` : ''}: ${input.comments}`, req);
      } catch (err) {
        return sendError(res, err, 400);
      }
    } else {
      const reopened = await prisma.$transaction(async (tx) => {
        const m = await tx.selectionStage.updateMany({
          where: { id: stage.id, status: 'Closed' },
          data: { status: 'Recording', reopenedAt: new Date(), reopenReason: input.comments, closedAt: null, closedById: null }
        });
        if (m.count === 0) return false;
        await tx.selectionStageResult.updateMany({ where: { stageId: stage.id }, data: { outcome: null } });
        await excoDecisions.record(tx, base);
        return true;
      });
      if (!reopened) return res.status(409).json({ error: 'The stage changed meanwhile - reload and try again' });
      for (const a of stage.assessors) await emailAssessor(a, stage, vacancy, { reopenReason: input.comments });
    }
    await audit(stage.vacancyId, `EXCO rejected the ${stage.name} report`, req, { nextStep: input.nextStep, excoReference: input.excoReference, comments: input.comments });
    await excoDecisions.announce(vacancy, 'Stage', 'Rejected', input.nextStep === 'EndRecruitment'
      ? 'The recruitment has been ended; the vacancy can be readvertised.'
      : `The ${stage.name} results have been reopened to be looked at again.`);
    broadcastDashboardEvent('SelectionStagesUpdated', { vacancyId: stage.vacancyId });
    res.status(201);
    return list(params, res);
  }

  const passedIds = stage.results.filter((r) => r.outcome === 'Pass').map((r) => r.applicationId);
  if (input.struckOff.some((id) => !passedIds.includes(id))) return res.status(422).json({ error: 'Only candidates who passed the stage can be struck off' });
  if (input.decision === 'ApprovedWithChanges' && !input.struckOff.length) {
    return res.status(400).json({ error: 'Nothing was changed - record the decision as Approved, or mark who EXCO struck off' });
  }
  if (input.order.length) return res.status(400).json({ error: 'A stage report has no order to change' });
  const out = stage.results.filter((r) => r.outcome === 'Fail' || input.struckOff.includes(r.applicationId));
  const name = (id) => stage.results.find((r) => r.applicationId === id)?.application.candidate.fullName;
  const now = new Date();
  const ok = await prisma.$transaction(async (tx) => {
    const m = await tx.selectionStage.updateMany({ where: { id: stage.id, status: 'Closed' }, data: { status: 'Decided', decidedAt: now } });
    if (m.count === 0) return false;
    if (out.length) {
      await tx.application.updateMany({
        where: { id: { in: out.map((r) => r.applicationId) }, status: 'Shortlisted' },
        data: {
          status: 'Rejected', rejectedAt: now, rejectedById: req.user.id, rejectionReason: excoDecisions.CANDIDATE_REASON,
          statusBeforeRejection: 'Shortlisted', regretHeldAt: now, rank: null, listStatus: null, rankVersion: { increment: 1 }
        }
      });
    }
    await excoDecisions.record(tx, {
      ...base,
      changes: input.struckOff.length ? { struckOff: input.struckOff.map((id) => ({ applicationId: id, candidateName: name(id) })) } : null
    });
    return true;
  });
  if (!ok) return res.status(409).json({ error: 'The stage changed meanwhile - reload and try again' });
  const actor = auditService.actorFrom(req);
  await auditService.recordMany(out.map((r) => ({
    entityType: 'Application', entityId: r.applicationId, actor,
    action: input.struckOff.includes(r.applicationId)
      ? `Application rejected (struck off by EXCO after the ${stage.name})`
      : `Application rejected (did not pass the ${stage.name}, EXCO approved the report)`,
    after: { status: 'Rejected' }, fields: ['status']
  })));
  const goingOn = passedIds.length - input.struckOff.length;
  const next = await prisma.selectionStage.findFirst({ where: { vacancyId: stage.vacancyId, position: { gt: stage.position } }, orderBy: { position: 'asc' } });
  await audit(stage.vacancyId, `EXCO ${input.decision === 'Approved' ? 'approved' : 'approved with changes'} the ${stage.name} report`, req, {
    excoReference: input.excoReference, goingOn, notGoingOn: out.map((r) => r.applicationId)
  });
  await excoDecisions.announce(vacancy, 'Stage', input.decision,
    `${goingOn} candidate(s) go on${next ? ` to the ${next.name}` : ' to the interviews'}; ${out.length} not going on will be thanked once the vacancy is filled or closed.`);
  broadcastDashboardEvent('SelectionStagesUpdated', { vacancyId: stage.vacancyId });
  res.status(201);
  return list(params, res);
}

module.exports = {
  list, create, update, remove, addAssessor, removeAssessor, reissueLink, invite, recordResult, close, attachReport, decideExco,
  present, poolWhere, linkFor, emailAssessor, STAGE_INCLUDE
};
