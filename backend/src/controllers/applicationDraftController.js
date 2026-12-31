const conflictOfInterest = require('../services/conflictOfInterestService');
const { sendError } = require('../utils/errorResponse');
const vacancyModel = require('../models/vacancyModel');
const applicationModel = require('../models/applicationModel');
const candidateModel = require('../models/candidateModel');
const workflow = require('../services/workflowService');
const withdrawal = require('../services/applicationWithdrawalService');
const audit = require('../services/auditService');
const applicationDocumentModel = require('../models/applicationDocumentModel');
const evidence = require('../utils/screeningEvidence');
const { assessEligibility } = require('../services/screeningService');
const { fileUrl } = require('../middleware/upload');
const { removeUploads, uploadPath } = require('../utils/uploadFiles');
const fs = require('fs');
const { MAX_APPLICATION_UPLOAD_BYTES } = require('../middleware/uploadConstants');
const {
  assertPostingTypeEligible, assertVacancyAcceptingApplications, assertBeforeDeadline
} = require('../utils/applicationEligibility');
const { broadcastDashboardEvent } = require('../realtime/dashboardSocket');
const { notifyAllHrStaff } = require('../services/notificationService');
const { escapeHtml } = require('../utils/interviewFormat');
const { formatAs } = require('../utils/textCase');
const { employmentCheck } = require('../utils/employmentCheck');

const { snapshotDesirable, snapshotDisqualifying } = require('../utils/applicationAnswers');
const submission = require('../services/applicationSubmissionService');

// REPLACES the old single-step submit() entirely - having two parallel
// "create an application" code paths (one direct-to-Submitted, one
// draft-based) is exactly the kind of sibling-endpoint divergence this
// project has already been bitten by more than once. A candidate who
// wants to apply in one sitting just calls this, then immediately calls
// submit() below - two requests, but one shared set of eligibility
// checks, never two copies of the same logic drifting apart.
//
// Behaviour:
//  - No existing application for this (vacancy, candidate) pair -> create a new Draft.
//  - An existing Draft -> update it in place (this is how "keep editing
//    your draft" works - same endpoint, not a separate PATCH).
//  - An existing application in any OTHER status -> rejected. This is
//    what makes withdrawal a one-way door: a Withdrawn row still exists
//    for that (vacancyId, candidateId) pair, so it is found here and
//    rejected exactly like an already-Submitted one would be - no
//    special-casing needed, it falls out of the existing unique
//    constraint and this same branch.
async function saveDraft(req, res) {
  // Candidates upload academic documents only (the director's remarks, 31 Dec
  // 2026): a cover letter sent by an older page is not kept. One already on a
  // draft stays.
  if (req.files?.coverLetter?.[0]) await removeUploads(fileUrl(req.files.coverLetter[0]));
  const coverLetterFile = null;
  // A request refused below keeps nothing it uploaded.
  const refuse = async (status, body) => {
    await removeUploads(fileUrl(coverLetterFile));
    return res.status(status).json(body);
  };

  const vacancyId = Number(req.body.vacancyId);
  if (!Number.isInteger(vacancyId) || vacancyId < 1) return refuse(400, { error: 'Invalid vacancy id' });
  const vacancy = await vacancyModel.findById(vacancyId);
  if (!vacancy) return refuse(404, { error: 'Vacancy not found' });

  try {
    assertPostingTypeEligible(vacancy, req.user.candidateType);
    assertVacancyAcceptingApplications(vacancy);
    // CHANGED - a closed (deadline-passed) vacancy's draft can no longer be
    // created OR continued/edited here, applying to both branches below.
    // The Draft row itself is never deleted or hidden by this - it still
    // shows up on My Applications (with its Started date), just without a
    // working "Continue draft" link once its vacancy has closed.
    assertBeforeDeadline(vacancy);
  } catch (err) {
    await removeUploads(fileUrl(coverLetterFile));
    return sendError(res, err, 422);
  }

  // The wizard's Questions step - application-level (unlike the
  // candidate-level profile fields on Candidate, these vary per
  // application) - sent alongside the multipart draft-save request so a
  // single "Save as draft" persists everything the candidate has entered
  // so far, matching how coverLetter already works.
  // (A desired salary is no longer asked for; the column keeps older answers.)
  const { openToRelocate, earliestStartDate, whyThisRole, desirableResponses, disqualifyingResponses, referees } = req.body;
  const questionsData = {};
  if (openToRelocate !== undefined) questionsData.openToRelocate = openToRelocate || null;
  if (earliestStartDate !== undefined) questionsData.earliestStartDate = earliestStartDate ? new Date(earliestStartDate) : null;
  if (whyThisRole !== undefined) questionsData.whyThisRole = whyThisRole || null;
  // Answers to the vacancy's questions arrive as JSON strings (multipart
  // form fields are always strings) of [{ id, answer }] - see
  // snapshotAnswers.
  const parseList = (json) => {
    try {
      const parsed = JSON.parse(json);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };
  if (desirableResponses !== undefined) {
    questionsData.desirableResponses = snapshotDesirable(parseList(desirableResponses), vacancy);
  }
  if (disqualifyingResponses !== undefined) {
    questionsData.disqualifyingResponses = snapshotDisqualifying(parseList(disqualifyingResponses), vacancy);
  }

  // Three referees the candidate names for THIS application (see the
  // wizard's Referees step) - arrives the same way as
  // desirableResponses/disqualifyingResponses above (a JSON string, since
  // multipart form fields are always strings). Trimmed and capped at 3;
  // an entry with nothing at all in it is dropped rather than stored as an
  // empty placeholder. submit() below is what actually enforces all three
  // being complete - this is just parse-and-store.
  if (referees !== undefined) {
    let parsed = [];
    try {
      parsed = JSON.parse(referees);
    } catch {
      parsed = [];
    }
    questionsData.referees = (Array.isArray(parsed) ? parsed : [])
      .slice(0, 3)
      .map((r) => ({
        name: formatAs('name', r?.name || ''),
        relationship: (r?.relationship || '').trim(),
        organization: formatAs('title', r?.organization || ''),
        phone: (r?.phone || '').trim(),
        email: formatAs('email', r?.email || '')
      }))
      .filter((r) => r.name || r.relationship || r.organization || r.phone || r.email);
  }

  const existing = await applicationModel.findFirst({ vacancyId, candidateId: req.user.id });

  // Saves onto an existing Draft; a new cover letter replaces the old file.
  const updateDraft = async (draft) => {
    const data = { ...questionsData };
    if (coverLetterFile) data.coverLetterUrl = fileUrl(coverLetterFile);
    const updated = await applicationModel.update(draft.id, data);
    if (coverLetterFile && draft.coverLetterUrl && draft.coverLetterUrl !== data.coverLetterUrl) {
      await removeUploads(draft.coverLetterUrl);
    }
    return updated;
  };

  if (existing) {
    if (existing.status !== 'Draft') {
      const message = existing.status === 'Withdrawn'
        ? 'You have already withdrawn from this vacancy and cannot re-apply'
        : 'You have already applied to this vacancy';
      return refuse(409, { error: message });
    }
    return res.json(await updateDraft(existing));
  }

  try {
    const application = await applicationModel.create({
      vacancyId,
      candidateId: req.user.id,
      coverLetterUrl: fileUrl(coverLetterFile),
      status: 'Draft',
      ...questionsData
    });
    res.status(201).json(application);
  } catch (err) {
    // Two concurrent saveDraft calls for the same (vacancyId, candidateId)
    // pair - e.g. the apply wizard auto-saving on more than one "Continue"
    // click in quick succession - can both reach the findFirst check above
    // before either has actually inserted a row, so both attempt create()
    // and the loser hits this unique constraint. Falling back to updating
    // the winner's row keeps this endpoint safe to call concurrently,
    // rather than surfacing a raw database error to the candidate.
    if (err.code === 'P2002') {
      const winner = await applicationModel.findFirst({ vacancyId, candidateId: req.user.id });
      if (winner) return res.json(await updateDraft(winner));
    }
    throw err;
  }
}

// The real gate (services/applicationSubmissionService.js): every
// eligibility check, then the submission. This is the only place
// ApplicationSnapshot gets captured, matching the principle that it
// represents "what was true when the candidate committed to applying," not a
// work in progress. Nobody outside HR hears about a single application: the
// hiring manager is told at each stage of the vacancy instead.
async function loadOwnApplication(req, res) {
  const applicationId = Number(req.params.id);
  if (!Number.isInteger(applicationId)) { res.status(400).json({ error: 'Invalid application id' }); return null; }
  const application = await applicationModel.findById(applicationId);
  if (!application) { res.status(404).json({ error: 'Application not found' }); return null; }
  if (application.candidateId !== req.user.id) { res.status(403).json({ error: 'This is not your application' }); return null; }
  return application;
}

const refused = (res, err) => {
  if (err instanceof submission.SubmissionRefused) return res.status(err.status).json(err.body);
  throw err;
};

async function submit(req, res) {
  const application = await loadOwnApplication(req, res);
  if (!application) return undefined;
  try {
    const updated = await submission.submitNow(application, {
      candidateId: req.user.id, candidateType: req.user.candidateType, body: req.body, actor: audit.actorFrom(req)
    });
    return res.json(updated);
  } catch (err) {
    return refused(res, err);
  }
}

// "Submit when verified" - an Internal candidate whose UCAA employment HR
// hasn't verified yet: every other check now, and the application goes in by
// itself when HR verifies them (services/applicationSubmissionService.js).
// Already verified: it is simply submitted.
async function submitWhenVerified(req, res) {
  const application = await loadOwnApplication(req, res);
  if (!application) return undefined;
  try {
    const result = await submission.queue(application, {
      candidateId: req.user.id, candidateType: req.user.candidateType, body: req.body, actor: audit.actorFrom(req)
    });
    return res.json(result.submitted ? { submitted: true, application: result.submitted } : { queued: true, application: result.queued });
  } catch (err) {
    return refused(res, err);
  }
}

// Back to an ordinary draft.
async function cancelSubmitWhenVerified(req, res) {
  const application = await loadOwnApplication(req, res);
  if (!application) return undefined;
  if (application.status !== 'Draft') return res.status(422).json({ error: 'This application has already been submitted' });
  return res.json(await submission.cancelQueue(application, { actor: audit.actorFrom(req) }));
}

// Where the application had got to, for HR's notice.
const WITHDRAWN_AT = {
  Submitted: 'after applying', UnderReview: 'while under review', ShortlistProposed: 'while proposed for the interview shortlist',
  Shortlisted: 'after being shortlisted for interview', InterviewScheduled: 'with an interview booked', Interviewed: 'after being interviewed'
};

// All HR staff are told - except anyone who applied for this vacancy, who
// has no business hearing about the other applicants. Never fails the
// withdrawal, which has already happened.
async function notifyHrOfWithdrawal(application, reason, result) {
  try {
    const [vacancy, candidate] = await Promise.all([
      vacancyModel.findById(application.vacancyId),
      candidateModel.findById(application.candidateId)
    ]);
    const parts = [
      `${escapeHtml(candidate?.fullName || 'A candidate')} withdrew their application for "${escapeHtml(vacancy?.title || 'a vacancy')}"`
        + ` (${escapeHtml(vacancy?.jobRef || '')}) ${WITHDRAWN_AT[application.status] || ''}.`,
      reason ? `Reason given: ${escapeHtml(reason)}.` : null,
      result.cancelledInterviewIds.length
        ? `${result.cancelledInterviewIds.length === 1 ? 'Their interview has' : `${result.cancelledInterviewIds.length} interviews have`} been cancelled and the panel told.`
        : null,
      result.wasPrimary
        ? (result.promoted
          ? `They were Primary on the merit list: the next reserve (application #${result.promoted.id}) has moved up - record the offer to them once it is made.`
          : 'They were Primary on the merit list, and no reserve was available to move up.')
        : null
    ];
    const exceptIds = await conflictOfInterest.staffIdsAppliedFor(application.vacancyId);
    await notifyAllHrStaff('ApplicationWithdrawn', application.id, parts.filter(Boolean).join(' '), { exceptIds });
  } catch (err) {
    console.error(`Withdrawal notice for application ${application.id} failed:`, err);
  }
}

// Any stage before an offer (applicationWithdrawalService: upcoming
// interviews are cancelled, the merit list place is given up and a Primary's
// post goes to the next reserve). Once offered, they decline the offer.
//
// Cancelling a Draft is NOT the same event as withdrawing a Submitted
// application, and the two are deliberately handled differently:
//   - A Draft was never seen by HR and never represented a real
//     commitment, so cancelling it deletes the row outright, freeing the
//     (vacancyId, candidateId) slot so the candidate can start a
//     genuinely fresh application to the same vacancy.
//   - A Submitted application is a real, HR-visible commitment the
//     candidate is backing out of - that stays a one-way door (row kept
//     as Withdrawn, re-applying to the same vacancy is refused), per
//     Decision #8 in the candidate application workflow spec.
async function withdraw(req, res) {
  const applicationId = Number(req.params.id);
  if (!Number.isInteger(applicationId)) return res.status(400).json({ error: 'Invalid application id' });
  const application = await applicationModel.findById(applicationId);
  if (!application) return res.status(404).json({ error: 'Application not found' });
  if (application.candidateId !== req.user.id) {
    return res.status(403).json({ error: 'This is not your application' });
  }
  if (application.status === 'Draft') {
    // The draft's documents go with the row (onDelete: Cascade); their files too.
    const documents = await applicationDocumentModel.findByApplication(applicationId);
    await applicationModel.remove(applicationId);
    await removeUploads(application.cvUrl, application.coverLetterUrl, documents.map((d) => d.fileUrl));
    return res.json({ id: applicationId, vacancyId: application.vacancyId, cancelled: true });
  }

  // Optional - the candidate's prerogative, useful for HR reporting when given.
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 1000) : '';
  let result;
  try {
    result = await withdrawal.withdraw(application, reason);
  } catch (err) {
    return sendError(res, err);
  }
  const updated = await applicationModel.findById(applicationId);
  await audit.record({
    entityType: 'Application', entityId: applicationId, action: 'Application withdrawn by the candidate', actor: audit.actorFrom(req),
    before: application, after: updated, fields: ['status'], comment: reason || null,
    details: {
      ...(result.cancelledInterviewIds.length ? { cancelledInterviewIds: result.cancelledInterviewIds } : {}),
      ...(result.wasPrimary ? { leftMeritListAsPrimary: true, promotedApplicationId: result.promoted?.id || null } : {})
    }
  });
  await notifyHrOfWithdrawal(application, reason, result);
  broadcastDashboardEvent('ApplicationUpdated', { applicationId, vacancyId: application.vacancyId });
  // Never another applicant's row (result.promoted) - the caller is the candidate.
  res.json({ id: updated.id, vacancyId: updated.vacancyId, status: updated.status, withdrawalReason: updated.withdrawalReason });
}

// The apply wizard's early screening check: whether this candidate, as
// their profile stands now (and with the eligibility answers on their
// draft, if they have one), may apply to this vacancy. Same rules submit()
// enforces - see screeningService.assessEligibility. Only the reasons
// derived from the candidate's own data are returned, never other
// applicants' or HR's.
async function eligibility(req, res) {
  const vacancyId = Number(req.params.vacancyId);
  if (!Number.isInteger(vacancyId)) return res.status(400).json({ error: 'Invalid vacancy id' });
  const vacancy = await vacancyModel.findById(vacancyId);
  if (!vacancy) return res.status(404).json({ error: 'Vacancy not found' });

  const [candidate, application] = await Promise.all([
    candidateModel.findByIdWithRecords(req.user.id),
    applicationModel.findFirst({ vacancyId, candidateId: req.user.id })
  ]);
  const result = assessEligibility(application, candidate, vacancy);
  const documents = application ? await applicationDocumentModel.findByApplication(application.id) : [];
  const requirements = evidence.evidenceRequirements(vacancy, evidence.answersOf(application));
  const missing = new Set(evidence.missingEvidence(requirements, documents).map((r) => r.key));
  const academicCount = evidence.academicDocuments(vacancy, documents).length;
  res.json({
    ...result,
    academicDocuments: academicCount,
    // Whether HR has verified an internal candidate's employment - submitting
    // waits for it (submit, EMPLOYMENT_NOT_VERIFIED).
    employmentCheck: employmentCheck(candidate),
    // Academic evidence is covered by the Academic documents (academic: true).
    evidence: requirements.map((r) => ({ ...r, provided: r.academic ? academicCount > 0 : !missing.has(r.key) }))
  });
}

// Candidates upload academic documents only (the director's remarks, 31 Dec
// 2026), plus the evidence screening asks for; Other documents and an own CV
// on older applications stay, and can be removed. All of one application's
// uploads together are at most MAX_APPLICATION_UPLOAD_BYTES.
const DOCUMENT_CATEGORIES = ['Academic', 'Evidence'];
const RETIRED_CATEGORIES = ['Other', 'CV'];

// Bytes already uploaded to an application - files from before sizeBytes
// was kept are measured on disk (a missing file counts as nothing).
async function uploadedBytes(documents) {
  let total = 0;
  for (const d of documents) {
    if (Number.isInteger(d.sizeBytes)) { total += d.sizeBytes; continue; }
    const file = uploadPath(d.fileUrl);
    if (file) total += await fs.promises.stat(file).then((st) => st.size).catch(() => 0);
  }
  return total;
}

const megabytes = (bytes) => `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`;
const MAX_DOCUMENTS_PER_CATEGORY = 10;
const MAX_DOCUMENTS_PER_EVIDENCE = 5;

// Loads an application for a document change: must be the caller's own and
// still a Draft - once submitted, what HR received is fixed.
async function loadOwnDraft(req, res) {
  const applicationId = Number(req.params.id);
  if (!Number.isInteger(applicationId)) { res.status(400).json({ error: 'Invalid application id' }); return null; }
  const application = await applicationModel.findById(applicationId);
  if (!application) { res.status(404).json({ error: 'Application not found' }); return null; }
  if (application.candidateId !== req.user.id) { res.status(403).json({ error: 'This is not your application' }); return null; }
  if (application.status !== 'Draft') {
    res.status(422).json({ error: 'Documents can only be changed before the application is submitted' });
    return null;
  }
  return application;
}

// One academic or other supporting document, uploaded as soon as the
// candidate picks it (not held until the next draft save).
async function addDocument(req, res) {
  // A refused upload isn't kept.
  const refuse = async (status, body) => {
    await removeUploads(fileUrl(req.file));
    return res.status(status).json(body);
  };
  const application = await loadOwnDraft(req, res);
  if (!application) { await removeUploads(fileUrl(req.file)); return; }
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  const category = req.body.category;
  if (RETIRED_CATEGORIES.includes(category)) {
    return refuse(400, { error: 'Only academic documents can be attached, and the evidence this role asks for', code: 'ACADEMIC_ONLY' });
  }
  if (!DOCUMENT_CATEGORIES.includes(category)) {
    return refuse(400, { error: `Document category must be one of: ${DOCUMENT_CATEGORIES.join(', ')}` });
  }
  let evidenceKey = null;
  let label = (req.body.label || '').trim().slice(0, 150) || null;
  if (category === 'Evidence') {
    // Filed under one of this vacancy's evidence requirements, labelled
    // with it so HR sees what it is meant to prove.
    evidenceKey = String(req.body.evidenceKey || '');
    const vacancy = await vacancyModel.findById(application.vacancyId);
    const requirement = evidence.KEY_RE.test(evidenceKey) ? evidence.requirementFor(vacancy, evidenceKey) : null;
    if (!requirement) return refuse(400, { error: 'Say which requirement this document is evidence for' });
    // Academic evidence is uploaded once, with the Academic documents.
    if (requirement.academic) {
      return refuse(400, { error: 'Upload academic documents under Academic documents, describing what each one is', code: 'USE_ACADEMIC_DOCUMENTS' });
    }
    const mine = await applicationDocumentModel.findByApplication(application.id);
    if (mine.filter((d) => d.evidenceKey === evidenceKey).length >= MAX_DOCUMENTS_PER_EVIDENCE) {
      return refuse(422, { error: `You can attach at most ${MAX_DOCUMENTS_PER_EVIDENCE} documents for one requirement` });
    }
    label = requirement.label.slice(0, evidence.MAX_LABEL);
  } else if (category === 'Academic' && !label) {
    // The description is what tells HR and the committee which of the
    // vacancy's academic requirements the document answers.
    return refuse(400, { error: 'Describe the document, e.g. "BSc Computer Science degree certificate"', code: 'DESCRIPTION_REQUIRED' });
  } else if (await applicationDocumentModel.countByApplication(application.id, category) >= MAX_DOCUMENTS_PER_CATEGORY) {
    return refuse(422, { error: `You can attach at most ${MAX_DOCUMENTS_PER_CATEGORY} documents of this kind` });
  }
  const used = await uploadedBytes(await applicationDocumentModel.findByApplication(application.id));
  if (used + req.file.size > MAX_APPLICATION_UPLOAD_BYTES) {
    return refuse(422, {
      error: `This file would take your uploads past the ${megabytes(MAX_APPLICATION_UPLOAD_BYTES)} allowed for one application (${megabytes(used)} used). Remove a document or attach a smaller file.`,
      code: 'UPLOAD_LIMIT_REACHED', usedBytes: used, limitBytes: MAX_APPLICATION_UPLOAD_BYTES
    });
  }
  const document = await applicationDocumentModel.create({
    applicationId: application.id, category, label, evidenceKey, sizeBytes: req.file.size,
    fileUrl: fileUrl(req.file), originalName: req.file.originalname.slice(0, 190)
  });
  res.status(201).json(document);
}

async function removeDocument(req, res) {
  const application = await loadOwnDraft(req, res);
  if (!application) return;
  const documentId = Number(req.params.documentId);
  const document = Number.isInteger(documentId) ? await applicationDocumentModel.findById(documentId) : null;
  if (!document || document.applicationId !== application.id) return res.status(404).json({ error: 'Document not found' });
  await applicationDocumentModel.remove(documentId);
  await removeUploads(document.fileUrl);
  res.json({ id: documentId, removed: true });
}

module.exports = { saveDraft, submit, submitWhenVerified, cancelSubmitWhenVerified, withdraw, eligibility, addDocument, removeDocument };
