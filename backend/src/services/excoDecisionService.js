const crypto = require('crypto');
const fs = require('fs');
const prisma = require('../config/db');
const { AppError } = require('../utils/errorResponse');
const { fileUrl, uploadSupportingDocument } = require('../middleware/upload');
const closure = require('./vacancyClosureService');
const audit = require('./auditService');
const hiringManagers = require('./hiringManagerService');
const conflictOfInterest = require('./conflictOfInterestService');
const advertEvidence = require('../models/vacancyAdvertEvidenceModel');
const { notify } = require('./notificationService');
const { notifyCandidate } = require('./candidateNotificationService');

// EXCO's decisions on the reports (UAT, 8 Dec 2026). EXCO meets outside the
// system; HR records each decision with two files (17 Dec 2026): the final
// report HR sent to EXCO (required) and EXCO's minute (optional then, but
// the vacancy can't close until every decision has one - addMinute,
// missingMinutes). Approved,
// ApprovedWithChanges (candidates struck off - and, on the interview report,
// the order of appointment changed) or Rejected, with the reference, date,
// EXCO's comments and the signed copy as evidence. Every decision is kept
// (ExcoDecision). The shortlisting report: excoShortlistController; the
// interview report: interviewPanelController.decideExco.
//
// A candidate EXCO strikes off is told only that their application was not
// successful, and thanked - never that EXCO struck them off; the full
// reason stays in the audit trail for HR.

const OUTCOMES = ['Approved', 'ApprovedWithChanges', 'Rejected'];
const NEXT_STEPS = {
  Shortlisting: ['ReviseShortlist', 'EndRecruitment'],
  Interview: ['ReopenPanel', 'EndRecruitment'],
  Stage: ['ReopenStage', 'EndRecruitment'] // a cut-off stage's report (15 Dec 2026)
};
const OUTCOME_WORDS = { Approved: 'approved', ApprovedWithChanges: 'approved with changes', Rejected: 'rejected' };
const REPORT_WORDS = { Shortlisting: 'shortlisting report', Interview: 'interview report', Stage: 'cut-off stage report' };
const MIN_REASON = 10;

// What My applications shows for it (the rejection reason is shown there).
const CANDIDATE_REASON = 'Your application was not successful on this occasion.';

function thankYou(title) {
  return `Thank you for your interest in the position of ${title} at UCAA, and for the time and effort you gave to our selection process. `
    + 'We regret to let you know that your application has not been successful on this occasion. We encourage you to apply for future vacancies that match your skills and experience.';
}

const cleanText = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) || null : null);

function parseIds(value, name) {
  if (value == null || value === '') return [];
  let list = value;
  if (typeof value === 'string') {
    try { list = JSON.parse(value); } catch { throw new AppError(`${name} must be a list of application ids`, 400); }
  }
  if (!Array.isArray(list)) throw new AppError(`${name} must be a list of application ids`, 400);
  const ids = list.map(Number);
  if (!ids.every((id) => Number.isInteger(id) && id > 0)) throw new AppError(`${name} must be a list of application ids`, 400);
  return ids;
}

/**
 * The decision as HR entered it. Throws a 400 AppError. `decision` defaults
 * to Approved, or ApprovedWithChanges when candidates are struck off (as the
 * EXCO shortlist step worked before decisions were recorded).
 */
function parse(report, body = {}) {
  const struckOff = [...new Set(parseIds(body.struckOff, 'struckOff'))];
  const order = parseIds(body.order, 'order');
  const decision = body.decision || (struckOff.length ? 'ApprovedWithChanges' : 'Approved');
  if (!OUTCOMES.includes(decision)) throw new AppError(`Choose EXCO's decision: ${OUTCOMES.join(', ')}`, 400);
  let decidedOn = null;
  if (body.approvedOn || body.decidedOn) {
    decidedOn = new Date(body.decidedOn || body.approvedOn);
    if (Number.isNaN(decidedOn.getTime()) || decidedOn > new Date()) throw new AppError('The date of EXCO’s decision must be a real date, not in the future', 400);
  }
  const comments = cleanText(body.comments, 4000);
  const nextStep = decision === 'Rejected' ? body.nextStep : null;
  if (decision === 'Rejected') {
    if (!NEXT_STEPS[report].includes(nextStep)) throw new AppError(`Say what happens next: ${NEXT_STEPS[report].join(' or ')}`, 400, 'NEXT_STEP_REQUIRED');
    if (!comments || comments.length < MIN_REASON) throw new AppError('Record EXCO’s reasons for rejecting the report (10 characters or more)', 400, 'COMMENTS_REQUIRED');
    if (struckOff.length || order.length) throw new AppError('A rejected report has no candidates struck off or reordered', 400);
  }
  if (decision === 'Approved' && struckOff.length) throw new AppError('Candidates struck off means EXCO approved with changes', 400);
  return {
    decision, nextStep, comments, struckOff, order, decidedOn,
    excoReference: cleanText(body.excoReference, 191),
    reorderReason: cleanText(body.reorderReason, 2000)
  };
}

// The upload fields of a decision: report (the final report HR sent to
// EXCO; "document" is read as it, for older clients) and minute (EXCO's).
// Whatever was uploaded is removed again if the request is refused.
const uploads = [
  uploadSupportingDocument.fields([{ name: 'report', maxCount: 1 }, { name: 'minute', maxCount: 1 }, { name: 'document', maxCount: 1 }]),
  (req, res, next) => {
    const files = req.files || {};
    req.file = files.report?.[0] || files.document?.[0];
    req.minuteFile = files.minute?.[0];
    const all = Object.values(files).flat();
    res.on('finish', () => {
      if (res.statusCode >= 400) for (const f of all) fs.promises.unlink(f.path).catch(() => {});
    });
    next();
  }
];

async function stored(file, fallbackName) {
  if (!file.size) throw new AppError(`${fallbackName} is an empty file - scan it again`, 422);
  const hash = crypto.createHash('sha256').update(await fs.promises.readFile(file.path)).digest('hex');
  return { url: fileUrl(file), name: String(file.originalname || fallbackName).slice(0, 190), hash };
}

/**
 * The files of a decision being recorded: the final report (required) and
 * EXCO's minute (optional - but ending the recruitment closes the vacancy,
 * which needs it). Throws a 400/422 AppError.
 */
async function evidence(req, input = {}) {
  if (!req.file) throw new AppError('Attach the final report HR sent to EXCO', 400, 'REPORT_REQUIRED');
  if (!req.minuteFile && input.nextStep === 'EndRecruitment') {
    throw new AppError('Ending the recruitment closes the vacancy - attach EXCO’s minute', 400, 'MINUTE_REQUIRED');
  }
  const report = await stored(req.file, 'The final report');
  const minute = req.minuteFile ? await stored(req.minuteFile, 'EXCO’s minute') : null;
  return {
    reportUrl: report.url, reportName: report.name, reportHash: report.hash,
    ...(minute ? { documentUrl: minute.url, documentName: minute.name, documentHash: minute.hash, minuteAddedAt: new Date(), minuteAddedById: req.user.id } : {})
  };
}

const REPORT_LABEL = { Shortlisting: 'the shortlisting report', Interview: 'the interview report', Stage: 'a cut-off stage report' };
// The report a decision was on, in words - a stage's by its name.
async function reportLabels(rows) {
  const ids = [...new Set(rows.map((r) => r.stageId).filter(Boolean))];
  const stages = ids.length ? (await prisma.selectionStage.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) || []) : [];
  return (r) => {
    const stage = r.stageId && stages.find((s) => s.id === r.stageId);
    return stage ? `the ${stage.name} report` : REPORT_LABEL[r.report] || 'a report';
  };
}

/** The decisions on a vacancy still without EXCO's minute (oldest first). */
async function missingMinutes(vacancyId) {
  const rows = await prisma.excoDecision.findMany({ where: { vacancyId, documentUrl: null }, orderBy: { recordedAt: 'asc' } }) || [];
  const labelOf = await reportLabels(rows);
  return rows.map((r) => ({ id: r.id, report: r.report, label: `EXCO's decision on ${labelOf(r)}${r.excoReference ? ` (${r.excoReference})` : ''}` }));
}

/** Refuses a closure while any EXCO decision on the vacancy has no minute. */
async function assertMinutes(vacancyId) {
  const missing = await missingMinutes(vacancyId);
  if (missing.length) {
    throw Object.assign(new AppError(`Attach EXCO's minute first - missing for: ${missing.map((m) => m.label).join('; ')}`, 409, 'EXCO_MINUTE_MISSING'), { missing });
  }
}

/** POST .../exco-decisions/:decisionId/minute - EXCO's minute, added later (once). */
async function addMinute(req, vacancyId, decisionId) {
  if (!req.minuteFile && !req.file) throw new AppError('Attach EXCO’s minute', 400, 'MINUTE_REQUIRED');
  const decision = await prisma.excoDecision.findFirst({ where: { id: decisionId, vacancyId } });
  if (!decision) throw new AppError('That EXCO decision is not on this vacancy', 404);
  if (decision.documentUrl) throw new AppError('This decision already has EXCO’s minute', 409, 'MINUTE_ATTACHED');
  const minute = await stored(req.minuteFile || req.file, 'EXCO’s minute');
  const moved = await prisma.excoDecision.updateMany({
    where: { id: decision.id, documentUrl: null },
    data: { documentUrl: minute.url, documentName: minute.name, documentHash: minute.hash, minuteAddedAt: new Date(), minuteAddedById: req.user.id }
  });
  if (moved.count === 0) throw new AppError('This decision already has EXCO’s minute', 409, 'MINUTE_ATTACHED');
  await audit.record({
    entityType: 'Vacancy', entityId: vacancyId, action: `EXCO minute attached to the decision on ${(await reportLabels([decision]))(decision)}`, actor: audit.actorFrom(req),
    after: { documentName: minute.name }, fields: ['documentName'], details: { excoDecisionId: decision.id }
  });
  return prisma.excoDecision.findUnique({ where: { id: decision.id } });
}

function record(client, data) {
  return client.excoDecision.create({ data });
}

/** Every decision on a vacancy's report, newest first, with who recorded it. */
async function history(vacancyId, report) {
  const rows = await prisma.excoDecision.findMany({ where: { vacancyId, report }, orderBy: { recordedAt: 'desc' } }) || [];
  const people = rows.length
    ? await prisma.staffUser.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.recordedById))] } }, select: { id: true, name: true } })
    : [];
  return rows.map((r) => ({ ...r, recordedBy: people.find((p) => p.id === r.recordedById) || null }));
}

/** EXCO's order of appointment from its latest interview report decision, or null. */
async function excoOrder(vacancyId) {
  const latest = await prisma.excoDecision.findFirst({
    where: { vacancyId, report: 'Interview', decision: { in: ['Approved', 'ApprovedWithChanges'] } },
    orderBy: { recordedAt: 'desc' }
  });
  const reordered = latest?.changes?.reordered;
  if (!latest || !Array.isArray(reordered) || !reordered.length) return null;
  return { order: latest.changes.order || [], reason: latest.changes.reorderReason || null, excoReference: latest.excoReference, decidedOn: latest.decidedOn };
}

/**
 * EXCO rejected the report and HR chose to end the recruitment: the vacancy
 * closes and every application still in play is closed and its candidate
 * told (vacancyClosureService). A published vacancy needs evidence it was
 * advertised on file, as any closure does.
 */
async function assertCanEnd(vacancy) {
  // Ending the recruitment closes the vacancy: every earlier decision needs
  // its minute too (the one being recorded brings its own).
  await assertMinutes(vacancy.id);
  if (vacancy.status !== 'PendingApproval' && !(await advertEvidence.countByVacancy(vacancy.id))) {
    throw new AppError('Add the evidence that the vacancy was advertised (on the vacancy page) before ending the recruitment', 400, 'ADVERT_EVIDENCE_REQUIRED');
  }
}

async function endRecruitment(vacancy, reason, req) {
  await assertCanEnd(vacancy);
  const ended = await closure.endRecruitment(vacancy, vacancy.status, reason, req.user.id);
  if (ended.conflict) throw new AppError('The vacancy changed meanwhile - reload and try again', 409);
  await closure.afterEnded(vacancy, ended, reason, audit.actorFrom(req));
  await hiringManagers.notify(vacancy, 'recruitmentEnded', { reason });
  return ended;
}

/** Tell each struck-off candidate, and thank them - never why. */
async function tellStruckOff(candidates, title) {
  for (const c of candidates) {
    await notifyCandidate(c.candidateId, 'ApplicationRejected', thankYou(title))
      .catch((err) => console.error(`Notice to candidate ${c.candidateId} failed:`, err.message));
  }
}

/** The Principal HR Officers (not applicants for it) and the hiring manager hear of every decision. */
async function announce(vacancy, report, decision, next) {
  const message = `EXCO ${OUTCOME_WORDS[decision]} the ${REPORT_WORDS[report]} for ${vacancy.jobRef} ${vacancy.title}.${next ? ` ${next}` : ''}`;
  try {
    const applied = new Set(await conflictOfInterest.staffIdsAppliedFor(vacancy.id).catch(() => []));
    const phros = await prisma.staffUser.findMany({ where: { role: 'Principal_HR_Officer', active: true }, select: { id: true } }) || [];
    for (const { id } of phros.filter((p) => !applied.has(p.id))) {
      await notify(id, 'ExcoDecisionRecorded', vacancy.id, message, { email: false }).catch(() => {});
    }
  } catch (err) {
    console.error(`EXCO decision notice for vacancy ${vacancy.id} failed:`, err.message);
  }
  await hiringManagers.notify(vacancy, 'excoDecision', { report: REPORT_WORDS[report], outcome: OUTCOME_WORDS[decision], next });
}

module.exports = {
  OUTCOMES, NEXT_STEPS, CANDIDATE_REASON, MIN_REASON, thankYou, parse, uploads, evidence, missingMinutes, assertMinutes, addMinute, record, history, excoOrder, assertCanEnd, endRecruitment, tellStruckOff, announce
};
