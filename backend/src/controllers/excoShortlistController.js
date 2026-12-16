const fs = require('fs');
const prisma = require('../config/db');
const vacancyModel = require('../models/vacancyModel');
const audit = require('../services/auditService');
const meritList = require('../services/meritListService');
const { notifyCandidate } = require('../services/candidateNotificationService');
const hiringManagers = require('../services/hiringManagerService');
const { broadcastDashboardEvent } = require('../realtime/dashboardSocket');
const { computeExperienceYears, highestEducationLevel } = require('../services/screeningService');
const excoDecisions = require('../services/excoDecisionService');
const poolRegrets = require('../services/poolRegretService');
const { sendError } = require('../utils/errorResponse');

// EXCO approves the interview shortlist outside the system: once a
// Principal HR Officer has approved it here, HR prints it (GET, shown by
// ExcoShortlistPanel / the printable sheet), EXCO signs it, and HR attaches
// the signed copy (POST). Attaching it records the approval on every
// application it covers, rejects anyone EXCO struck off, and only then tells
// the candidates - so nobody hears "shortlisted" before EXCO has agreed. No
// first interview can be booked for an application without it
// (interviewController.assertExcoApproved).

const STRUCK_OFF_REASON = 'Not approved for interview by EXCO.';

function parseVacancyId(req, res) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: 'Invalid vacancy id' }); return null; }
  return id;
}

// Approved for interview here, not yet covered by an EXCO approval, and
// not yet interviewed (rounds booked before this step existed don't need it).
function awaitingWhere(vacancyId) {
  return { vacancyId, status: 'Shortlisted', excoApprovalId: null, interviewRounds: { none: {} } };
}

const AWAITING_SELECT = {
  id: true, rank: true, candidateId: true, committeeRank: true, committeeBand: true, committeeScore: true,
  shortlistApprovedAt: true,
  candidate: {
    select: {
      fullName: true, candidateType: true,
      education: { select: { qualificationLevel: true } },
      workExperience: { select: { startDate: true, endDate: true } }
    }
  }
};

function toRow(a) {
  return {
    applicationId: a.id, rank: a.rank, committeeRank: a.committeeRank, committeeBand: a.committeeBand, committeeScore: a.committeeScore,
    candidateName: a.candidate.fullName, candidateType: a.candidate.candidateType,
    highestEducationLevel: highestEducationLevel(a.candidate.education),
    experienceYears: Math.round(computeExperienceYears(a.candidate.workExperience) * 10) / 10
  };
}

// GET /api/vacancies/:id/exco-shortlist - who is waiting for EXCO, and the
// approvals attached so far.
async function get(req, res) {
  const vacancyId = parseVacancyId(req, res);
  if (!vacancyId) return;
  const vacancy = await vacancyModel.findById(vacancyId);
  if (!vacancy) return res.status(404).json({ error: 'Vacancy not found' });
  const [awaiting, approvals] = await Promise.all([
    prisma.application.findMany({ where: awaitingWhere(vacancyId), select: AWAITING_SELECT, orderBy: [{ rank: 'asc' }, { id: 'asc' }] }),
    prisma.excoShortlistApproval.findMany({
      where: { vacancyId }, orderBy: { uploadedAt: 'desc' },
      include: {
        uploadedBy: { select: { id: true, name: true } },
        applications: { select: { id: true, candidate: { select: { fullName: true } } } }
      }
    })
  ]);
  const decisions = await excoDecisions.history(vacancyId, 'Shortlisting');
  res.json({
    decisions,
    // EXCO receives the shortlisting report when a committee ran (else the one-page sheet).
    hasCommitteeReport: Boolean(await prisma.shortlistExercise.findFirst({ where: { vacancyId, status: 'Closed' }, select: { id: true } })),
    // Applicants the committee did not pass, still in the pool: rejected when EXCO's approval is recorded, thanked once the job is closed.
    notPassedToThank: await poolRegrets.countToThank(vacancyId, 'committee'),
    vacancy: {
      id: vacancy.id, jobRef: vacancy.jobRef, title: vacancy.title, positionsRequired: vacancy.positionsRequired,
      deadline: vacancy.deadline, location: vacancy.location, salaryScale: vacancy.salaryScale
    },
    awaiting: awaiting.map(toRow),
    approvals: approvals.map((a) => ({
      id: a.id, documentUrl: a.documentUrl, documentName: a.documentName, excoReference: a.excoReference, approvedOn: a.approvedOn,
      uploadedAt: a.uploadedAt, uploadedBy: a.uploadedBy, struckOff: a.struckOff || [],
      approved: a.applications.map((x) => ({ applicationId: x.id, candidateName: x.candidate.fullName }))
    }))
  });
}

function discard(file) {
  if (file?.path) fs.promises.rm(file.path, { force: true }).catch(() => {});
}

function parseStruckOff(value) {
  if (value == null || value === '') return [];
  let list = value;
  if (typeof value === 'string') {
    try { list = JSON.parse(value); } catch { return null; }
  }
  if (!Array.isArray(list)) return null;
  const ids = list.map(Number);
  return ids.every((id) => Number.isInteger(id) && id > 0) ? [...new Set(ids)] : null;
}

// POST /api/vacancies/:id/exco-shortlist (multipart: document, decision
// Approved | ApprovedWithChanges | Rejected, excoReference, approvedOn,
// comments, struckOff = JSON application ids EXCO did not approve, nextStep
// after a rejection: ReviseShortlist | EndRecruitment). EXCO decided on the
// shortlisting report (UAT, 8 Dec 2026); the decision is kept (ExcoDecision).
async function attach(req, res) {
  const vacancyId = parseVacancyId(req, res);
  if (!vacancyId) { discard(req.file); return; }
  try {
    let input;
    let doc;
    try {
      input = excoDecisions.parse('Shortlisting', req.body);
      doc = await excoDecisions.evidence(req, input);
    } catch (err) {
      discard(req.file);
      return sendError(res, err, 400);
    }
    const vacancy = await vacancyModel.findById(vacancyId);
    if (!vacancy) { discard(req.file); return res.status(404).json({ error: 'Vacancy not found' }); }

    const awaiting = await prisma.application.findMany({ where: awaitingWhere(vacancyId), select: AWAITING_SELECT });
    if (awaiting.length === 0) {
      discard(req.file);
      return res.status(422).json({ error: 'Nobody on this vacancy is waiting for EXCO’s decision - send the committee’s shortlist to the DHRA first' });
    }
    const base = {
      vacancyId, report: 'Shortlisting', decision: input.decision, excoReference: input.excoReference, decidedOn: input.decidedOn,
      comments: input.comments, nextStep: input.nextStep, ...doc, recordedById: req.user.id
    };
    const actor = audit.actorFrom(req);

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
          await excoDecisions.endRecruitment(vacancy, `EXCO rejected the shortlisting report${input.excoReference ? ` (${input.excoReference})` : ''}: ${input.comments}`, req);
        } catch (err) {
          return sendError(res, err, 400);
        }
      } else {
        // Back to HR: the proposed shortlist is withdrawn and its applicants
        // are under review again, for a new proposal from the committee's
        // ranking (or a fresh committee).
        const moved = await prisma.$transaction(async (tx) => {
          await excoDecisions.record(tx, base);
          return tx.application.updateMany({
            where: { ...awaitingWhere(vacancyId), id: { in: awaiting.map((a) => a.id) } },
            data: {
              status: 'UnderReview', rank: null, listStatus: null, rankVersion: { increment: 1 },
              shortlistProposedAt: null, shortlistProposedById: null, shortlistApprovedAt: null, shortlistApprovedById: null
            }
          });
        });
        await audit.recordMany(awaiting.map((a) => ({
          entityType: 'Application', entityId: a.id, action: 'Interview shortlist rejected by EXCO - back under review', actor,
          before: { status: 'Shortlisted' }, after: { status: 'UnderReview' }, fields: ['status'], comment: input.comments
        })));
        if (moved.count !== awaiting.length) console.warn(`EXCO rejection on vacancy ${vacancyId}: ${awaiting.length - moved.count} application(s) had moved on`);
      }
      await audit.record({
        entityType: 'Vacancy', entityId: vacancyId, action: 'EXCO rejected the shortlisting report', actor,
        after: { nextStep: input.nextStep, excoReference: input.excoReference, reportName: doc.reportName, minuteName: doc.documentName || null }, fields: ['nextStep', 'excoReference', 'reportName', 'minuteName'],
        comment: input.comments
      });
      await excoDecisions.announce(vacancy, 'Shortlisting', 'Rejected', input.nextStep === 'EndRecruitment'
        ? 'The recruitment has been ended; the vacancy can be readvertised.'
        : 'The shortlist is back with HR to review and send to the DHRA again.');
      broadcastDashboardEvent('ShortlistApproved', { vacancyId, excoRejected: true });
      return res.status(201).json({ decision: 'Rejected', nextStep: input.nextStep });
    }

    const awaitingIds = new Set(awaiting.map((a) => a.id));
    if (input.struckOff.some((id) => !awaitingIds.has(id))) {
      discard(req.file);
      return res.status(422).json({ error: 'Only candidates waiting for EXCO approval can be struck off' });
    }
    if (input.struckOff.length === awaiting.length) {
      discard(req.file);
      return res.status(422).json({ error: 'EXCO struck off everyone - record the decision as Rejected instead, and choose what happens next' });
    }
    const struck = awaiting.filter((a) => input.struckOff.includes(a.id));
    const approved = awaiting.filter((a) => !input.struckOff.includes(a.id));
    const now = new Date();

    // All or nothing, and only for applications still waiting - two people
    // attaching at once can't both record an approval for the same people.
    const approval = await prisma.$transaction(async (tx) => {
      const created = await tx.excoShortlistApproval.create({
        data: {
          // The approval's own copy: the final report HR sent to EXCO.
          vacancyId, documentUrl: doc.reportUrl, documentName: doc.reportName, documentHash: doc.reportHash,
          excoReference: input.excoReference, approvedOn: input.decidedOn, uploadedById: req.user.id,
          struckOff: struck.map((a) => ({ applicationId: a.id, candidateName: a.candidate.fullName }))
        }
      });
      const linked = await tx.application.updateMany({
        where: { ...awaitingWhere(vacancyId), id: { in: approved.map((a) => a.id) } }, data: { excoApprovalId: created.id }
      });
      if (linked.count !== approved.length) throw Object.assign(new Error('changed'), { code: 'CHANGED' });
      if (struck.length) {
        const rejected = await tx.application.updateMany({
          where: { ...awaitingWhere(vacancyId), id: { in: struck.map((a) => a.id) } },
          data: {
            // What the candidate sees is only that it was not successful.
            status: 'Rejected', rejectedAt: now, rejectedById: req.user.id, rejectionReason: excoDecisions.CANDIDATE_REASON,
            statusBeforeRejection: 'Shortlisted',
            // Told once the job is closed (heldRegretService), not now.
            regretHeldAt: now,
            rank: null, listStatus: null, ...meritList.CLEARED_MERIT, rankVersion: { increment: 1 }
          }
        });
        if (rejected.count !== struck.length) throw Object.assign(new Error('changed'), { code: 'CHANGED' });
      }
      await excoDecisions.record(tx, {
        ...base, excoShortlistApprovalId: created.id,
        changes: struck.length ? { struckOff: struck.map((a) => ({ applicationId: a.id, candidateName: a.candidate.fullName })) } : undefined
      });
      return created;
    }).catch((err) => {
      if (err.code === 'CHANGED') return null;
      throw err;
    });
    if (!approval) {
      discard(req.file);
      return res.status(409).json({ error: 'The shortlist changed while you were attaching this - refresh and try again' });
    }

    await audit.record({
      entityType: 'Vacancy', entityId: vacancyId, action: struck.length ? 'EXCO approved the shortlisting report with changes' : 'EXCO shortlist approval attached', actor,
      after: { approved: approved.length, struckOff: struck.length, excoReference: input.excoReference, documentName: approval.documentName },
      fields: ['approved', 'struckOff', 'excoReference', 'documentName'], details: { excoShortlistApprovalId: approval.id }, comment: input.comments
    });
    await audit.recordMany([
      ...approved.map((a) => ({
        entityType: 'Application', entityId: a.id, action: 'Approved for interview by EXCO', actor,
        details: { excoShortlistApprovalId: approval.id }, comment: input.excoReference
      })),
      ...struck.map((a) => ({
        entityType: 'Application', entityId: a.id, action: 'Application rejected (struck off by EXCO)', actor,
        before: { status: 'Shortlisted' }, after: { status: 'Rejected' }, fields: ['status'], comment: STRUCK_OFF_REASON
      }))
    ]);

    // Committed - a notification failure must not fail the request.
    for (const a of approved) {
      await notifyCandidate(a.candidateId, 'ApplicationShortlisted',
        `Good news - you've been shortlisted for interview for "${vacancy.title}". We'll be in touch with the date and time.`)
        .catch((err) => console.error(`Shortlisted notice to candidate ${a.candidateId} failed:`, err));
    }
    // The struck-off and those the committee did not pass will not be
    // interviewed: rejected now, thanked once the job is closed (UAT, 14 Dec 2026).
    const notPassed = await poolRegrets.thankPool(vacancy, 'committee', actor);
    await hiringManagers.notify(vacancy, 'shortlistApproved', { names: approved.map((a) => a.candidate.fullName) });
    await excoDecisions.announce(vacancy, 'Shortlisting', input.decision, struck.length ? `${struck.length} candidate(s) struck off.` : null);
    broadcastDashboardEvent('ShortlistApproved', { vacancyId, excoApproved: true });
    res.status(201).json({
      id: approval.id, decision: input.decision, approved: approved.length, struckOff: struck.length,
      notPassedRejected: notPassed, regretsHeld: struck.length + notPassed
    });
  } catch (err) {
    discard(req.file);
    throw err;
  }
}

// POST /api/vacancies/:id/exco-decisions/:decisionId/minute (multipart:
// minute) - EXCO's minute for a decision recorded without it (17 Dec 2026).
async function addMinute(req, res) {
  const vacancyId = Number(req.params.id);
  const decisionId = Number(req.params.decisionId);
  if (!Number.isInteger(vacancyId) || !Number.isInteger(decisionId)) return res.status(400).json({ error: 'Invalid id' });
  try {
    const decision = await excoDecisions.addMinute(req, vacancyId, decisionId);
    broadcastDashboardEvent('ExcoMinuteAttached', { vacancyId });
    res.status(201).json(decision);
  } catch (err) {
    sendError(res, err, 400);
  }
}

module.exports = { get, attach, addMinute, STRUCK_OFF_REASON };
