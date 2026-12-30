const conflictOfInterest = require('../services/conflictOfInterestService');
const { sendError, classifyError } = require('../utils/errorResponse');
const prisma = require('../config/db');
const excoDecisions = require('../services/excoDecisionService');
const vacancyModel = require('../models/vacancyModel');
const vacancyDraftModel = require('../models/vacancyDraftModel');
const applicationModel = require('../models/applicationModel');
const positionModel = require('../models/positionModel');
const orgApproval = require('../services/orgApprovalService');
const reportingLines = require('../services/reportingLineService');
const approvalNotices = require('../services/approvalNotificationService');
const requesterNotices = require('../services/requesterNoticeService');
const offerModel = require('../models/offerModel');
const workflow = require('../services/workflowService');
const audit = require('../services/auditService');
const slaModel = require('../models/slaModel');
const { notify } = require('../services/notificationService');
const requisitionService = require('../services/requisitionService');
const hiringManagers = require('../services/hiringManagerService');
const duplicateApplicants = require('../services/duplicateApplicantService');
const accessLog = require('../services/accessLogService');
const { sendRequisitionError } = require('./requisitionController');
const headcount = require('../services/headcountService');
const closure = require('../services/vacancyClosureService');
const heldRegrets = require('../services/heldRegretService');
const advertEvidence = require('../models/vacancyAdvertEvidenceModel');
const { fileUrl } = require('../middleware/upload');
const { removeUploads } = require('../utils/uploadFiles');
const vacancyProgress = require('../services/vacancyProgressService');
const { ROLE_RANK, hasRankOrDelegation } = require('../middleware/auth');
const { broadcastDashboardEvent } = require('../realtime/dashboardSocket');
const { toPublicVacancy } = require('../utils/publicVacancy');
const { sanitizeJobDescription } = require('../utils/htmlSanitizer');
const { screensApplicants } = require('../utils/screeningSuggestions');
const {
  validateVacancyEditableFields, parseDeadline, screeningQuestionCountError,
  normalizeStringList, normalizeDesirableRequirements, normalizeDisqualifyingRequirements, normalizeRequiredExamGrades
} = require('../utils/vacancyValidation');

// Statuses a vacancy must be in for candidates and guests to see it.
const PUBLIC_STATUSES = ['Open', 'PartiallyFilled'];

// Which posting type a non-staff viewer may see. Derived only from the
// verified token, never from anything the client sends; an anonymous
// visitor is treated as External.
function viewerPostingType(user) {
  return user?.type === 'candidate' && user.candidateType === 'Internal' ? 'Internal' : 'External';
}

// Shared by create() and readvertise() below - both construct a full
// Vacancy row the same way (same fields, same normalization), differing
// only in where positionId/reportsToPositionId/jobRef/status/
// readvertisedFromId come from. position and reportsToPositionId are
// passed in already-resolved/validated by the caller, never re-derived
// from body here.
function buildVacancyCreateData(position, reportsToPositionId, body, createdById) {
  const { postingType, deadline, salaryScale, regulatoryDriver, category, priority,
    minimumExperienceYears, minimumEducationLevel, preferredFieldOfStudy,
    minimumAge, maximumAge, minimumFlyingHours, minimumDegreeClass, requiredExamGrades,
    jobPurpose, essentialRequirements, desirableRequirements, disqualifyingRequirements,
    generalKnowledge, specialSkills, desirableQualifications,
    location, employmentCategory, internalSalaryRange, recruiterNotes,
    positionsRequired } = body;

  return {
    title: position.name, // immutable snapshot - protects history if Position is renamed later
    positionId: position.id,
    departmentId: position.departmentId, // derived, never independently supplied
    reportsToPositionId,
    salaryScale: salaryScale || null,
    minimumExperienceYears: minimumExperienceYears ? Number(minimumExperienceYears) : null,
    minimumEducationLevel: minimumEducationLevel || null,
    preferredFieldOfStudy: preferredFieldOfStudy || null,
    minimumAge: minimumAge ? Number(minimumAge) : null,
    maximumAge: maximumAge ? Number(maximumAge) : null,
    minimumFlyingHours: minimumFlyingHours ? Number(minimumFlyingHours) : null,
    minimumDegreeClass: minimumDegreeClass || null,
    requiredExamGrades: normalizeRequiredExamGrades(requiredExamGrades) ?? [],
    positionsRequired: positionsRequired !== undefined ? Number(positionsRequired) : 1,
    postingType, // required, validated by the caller - no more Open fallback
    deadline: parseDeadline(deadline),
    regulatoryDriver, category, priority,
    // Structured advert content (Job Purpose / Person Specification) -
    // all optional, normalized defensively since these arrive as nested
    // arrays/objects from the list-editor UI rather than plain scalars.
    // `?? []` rather than the `|| null` pattern used above, since an
    // explicit empty array is a valid "no items yet" value, not something
    // to be coerced to null.
    jobPurpose: sanitizeJobDescription(jobPurpose),
    essentialRequirements: normalizeStringList(essentialRequirements) ?? [],
    desirableRequirements: normalizeDesirableRequirements(desirableRequirements) ?? [],
    disqualifyingRequirements: normalizeDisqualifyingRequirements(disqualifyingRequirements) ?? [],
    generalKnowledge: normalizeStringList(generalKnowledge) ?? [],
    specialSkills: normalizeStringList(specialSkills) ?? [],
    desirableQualifications: normalizeStringList(desirableQualifications) ?? [],
    location: location || null,
    employmentCategory: employmentCategory || null,
    internalSalaryRange: internalSalaryRange || null,
    recruiterNotes: recruiterNotes || null,
    createdById
  };
}

// Title/Department come from the selected Position, not free text -
// resolved by the Position-table specification. positionsRequired,
// postingType, and deadline are validated the same way the original
// edge-case review required.
async function create(req, res) {
  const { positionId, reportsToPositionId, postingType, deadline, positionsRequired,
    employmentCategory, minimumAge, maximumAge, minimumFlyingHours, minimumDegreeClass } = req.body;

  const position = await positionModel.findById(Number(positionId));
  if (!position) {
    return res.status(400).json({ error: 'Select a valid title' });
  }
  if (!orgApproval.usablePosition(position)) {
    return res.status(400).json({ error: 'This title, its department or its directorate is not approved yet, so it cannot be used on a vacancy' });
  }

  // postingType is now required, no silent default. Removing
  // PostingType.Open means there is no longer a safe "both" fallback to
  // reach for; HR must explicitly choose Internal or External, since that
  // choice now determines the entire eligible audience with no overlap.
  if (!postingType) {
    return res.status(400).json({ error: 'Posting type (Internal or External) is required' });
  }

  const fieldErrors = validateVacancyEditableFields({
    positionsRequired, postingType, deadline, employmentCategory, minimumAge, maximumAge, minimumFlyingHours, minimumDegreeClass
  });
  const questionError = screeningQuestionCountError(
    normalizeDesirableRequirements(req.body.desirableRequirements), normalizeDisqualifyingRequirements(req.body.disqualifyingRequirements)
  );
  if (questionError) fieldErrors.push(questionError);
  if (fieldErrors.length) return res.status(400).json({ errors: fieldErrors });

  // Reports-To must be one of reportingLineService's options: a genuinely
  // senior position in the same department record - not merely one with a
  // matching department name elsewhere (the "CWG appears under five
  // directorates" case) - the directorate head, or, for a Director, the
  // Director General.
  let validatedReportsToId = null;
  if (reportsToPositionId) {
    const reportsTo = await positionModel.findById(Number(reportsToPositionId));
    const { options } = await reportingLines.optionsFor(position);
    if (!reportsTo || !options.some((o) => o.id === reportsTo.id)) {
      if (reportsTo && reportsTo.departmentId === position.departmentId && reportsTo.status === 'Approved' && reportsTo.level <= position.level) {
        return res.status(400).json({ error: 'The selected "Reports To" title must be senior to the vacancy’s own title' });
      }
      return res.status(400).json({ error: 'The selected "Reports To" title must be more senior and in the same department, or the head of the directorate (or the Director General, for a Director)' });
    }
    validatedReportsToId = reportsTo.id;
  }

  let hiringManager = {};
  if (req.body.hiringManager !== undefined) {
    const parsed = hiringManagers.parseHiringManager(req.body.hiringManager);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    hiringManager = parsed.data;
  }

  // Only from an uploaded, EXCO-approved requisition - re-read from the
  // stored document here, never taken from the request.
  let requisition;
  try {
    requisition = await requisitionService.forCreate(req.body, req.user.id);
    // Within the approved headcount, or an exception with a reason that a
    // Director authorises at approval (FR-ATS-006).
    const headcountException = await headcount.exceptionFor(position.id, Number(req.body.positionsRequired) || 1, req.body.headcountExceptionReason, req.user.id);
    if (headcountException) requisition.requisitionDetails = { ...requisition.requisitionDetails, headcountException };
  } catch (err) {
    return sendRequisitionError(res, err);
  }

  let vacancy;
  try {
    vacancy = await vacancyModel.createWithJobRef(postingType, {
    ...requisition,
    // FIXED - this was never set at all, so every vacancy defaulted to
    // the schema default (previously 'Open') and was immediately visible
    // to candidates, bypassing approval entirely. The schema default is
    // now also 'PendingApproval' as a second, independent line of
    // defense - this explicit value doesn't rely on that default alone.
    status: 'PendingApproval',
    ...hiringManager,
    ...buildVacancyCreateData(position, validatedReportsToId, req.body, req.user.id)
    });
  } catch (err) {
    // The same requisition submitted twice at once - the unique hash lets
    // only one through.
    if (err.code === 'P2002' && String(err.meta?.target || '').includes('requisitionDocumentHash')) {
      return res.status(409).json({ error: 'This requisition has just been used for another vacancy.', code: 'DUPLICATE_REQUISITION' });
    }
    throw err;
  }
  // The draft it was written in has served its purpose.
  const draftId = Number(req.body.draftId);
  if (Number.isInteger(draftId) && draftId > 0) {
    await vacancyDraftModel.removeMine(draftId, req.user.id).catch((err) => console.error(`Failed to remove vacancy draft ${draftId}:`, err));
  }
  await audit.record({
    entityType: 'Vacancy', entityId: vacancy.id, action: 'Vacancy created', actor: audit.actorFrom(req),
    details: {
      jobRef: vacancy.jobRef,
      requisition: requisition.requisitionDocumentName,
      editedFromRequisition: requisition.requisitionDetails.editedFields
    }
  });
  await askForApproval(vacancy, req, 'raised');
  broadcastDashboardEvent('VacancyPendingApproval', { vacancyId: vacancy.id });
  res.status(201).json(vacancy);
}

// Re-runs a closed vacancy as a brand new Vacancy row (own jobRef, goes
// through PendingApproval -> approve again) rather than reopening the same
// row in place - the closed original's applications/offers/rejections stay
// untouched as a clean historical record, same reasoning as every other
// snapshot-not-mutation field on this model (see the schema comment on
// readvertisedFromId). positionId/reportsToPositionId are inherited from
// the original, never re-picked here - same "fixed at creation" rule the
// HRDashboard edit modal already documents; everything else (postingType,
// deadline, salary, the full advert content...) is exactly as editable as
// it is on a fresh create(), since the frontend pre-fills a form from the
// closed vacancy's own values and HR can change any of them before
// submitting.
async function readvertise(req, res) {
  const vacancyId = Number(req.params.id);
  const vacancy = await vacancyModel.findById(vacancyId);
  if (!vacancy) return res.status(404).json({ error: 'Vacancy not found' });

  if (vacancy.status !== 'Closed') {
    return res.status(422).json({ error: 'Only a closed vacancy can be readvertised' });
  }

  const { postingType, positionsRequired, employmentCategory, minimumAge, maximumAge, minimumFlyingHours, minimumDegreeClass, deadline } = req.body;
  if (!postingType) {
    return res.status(400).json({ error: 'Posting type (Internal or External) is required' });
  }
  const fieldErrors = validateVacancyEditableFields({
    positionsRequired, postingType, deadline, employmentCategory, minimumAge, maximumAge, minimumFlyingHours, minimumDegreeClass
  });
  const questionError = screeningQuestionCountError(
    normalizeDesirableRequirements(req.body.desirableRequirements), normalizeDisqualifyingRequirements(req.body.disqualifyingRequirements)
  );
  if (questionError) fieldErrors.push(questionError);
  if (fieldErrors.length) return res.status(400).json({ errors: fieldErrors });
  let readvertiseHiringManager = {};
  if (req.body.hiringManager !== undefined) {
    const parsed = hiringManagers.parseHiringManager(req.body.hiringManager);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    readvertiseHiringManager = parsed.data;
  }

  // Re-fetched rather than trusting the closed row's own title/department -
  // if the underlying Position was renamed/moved since, the readvertised
  // posting should snapshot what's true now, exactly as create() does for
  // any brand new vacancy against this same position.
  const position = await positionModel.findById(vacancy.positionId);
  if (!position) {
    return res.status(400).json({ error: 'The title behind this vacancy no longer exists' });
  }

  const carried = requisitionService.carriedOver(vacancy);
  let headcountException;
  try {
    headcountException = await headcount.exceptionFor(position.id, Number(positionsRequired) || 1, req.body.headcountExceptionReason, req.user.id);
  } catch (err) {
    return sendRequisitionError(res, err);
  }
  const { headcountException: _old, ...carriedDetails } = carried.requisitionDetails || {};
  carried.requisitionDetails = { ...carriedDetails, ...(headcountException ? { headcountException } : {}) };

  const created = await vacancyModel.createWithJobRef(postingType, {
    status: 'PendingApproval',
    readvertisedFromId: vacancy.id,
    // Re-running the same approved position - same requisition.
    ...carried,
    // The same hiring manager, unless HR names another.
    hiringManagerName: vacancy.hiringManagerName, hiringManagerEmail: vacancy.hiringManagerEmail,
    hiringManagerEntraId: vacancy.hiringManagerEntraId, hiringManagerJobTitle: vacancy.hiringManagerJobTitle,
    ...readvertiseHiringManager,
    ...buildVacancyCreateData(position, vacancy.reportsToPositionId, req.body, req.user.id)
  });
  await audit.record({
    entityType: 'Vacancy', entityId: created.id, action: 'Vacancy created (readvertisement)', actor: audit.actorFrom(req),
    details: { jobRef: created.jobRef, readvertisedFromId: vacancy.id }
  });
  await audit.record({
    entityType: 'Vacancy', entityId: vacancy.id, action: 'Vacancy readvertised', actor: audit.actorFrom(req),
    details: { readvertisedAsId: created.id, jobRef: created.jobRef }
  });
  await askForApproval(created, req, 'readvertised');
  broadcastDashboardEvent('VacancyPendingApproval', { vacancyId: created.id });
  res.status(201).json(created);
}

// What CAN be edited after creation: positionsRequired (guarded against
// dropping below already-accepted offers), postingType, deadline,
// salaryScale, jobPurpose, regulatoryDriver/category/priority.
// What CANNOT: positionId, departmentId, reportsToPositionId, jobRef -
// these are fixed at creation, consistent with `title` being an
// immutable snapshot rather than a live pointer.

// The shortlisting committee assesses every applicant, which is why rating
// opens only after the deadline (shortlistCommitteeController.openRating):
// the applicants are assigned to raters once, then. A deadline moved back
// into the future after that would let in applicants nobody is assigned to
// - so it is refused; more applications mean a readvertisement.
const COMMITTEE_ASSESSING = {
  error: 'The shortlisting committee has started assessing the applicants, so this vacancy can no longer take new applications. '
    + 'Readvertise it to invite more.',
  code: 'COMMITTEE_ASSESSING'
};
const reopensApplications = (deadline) => Boolean(deadline) && new Date(deadline) > new Date();
async function committeeAssessing(vacancyId) {
  const exercise = await prisma.shortlistExercise.findUnique({ where: { vacancyId }, select: { status: true } });
  return Boolean(exercise) && exercise.status !== 'Setup';
}

async function update(req, res) {
  const vacancyId = Number(req.params.id);
  const vacancy = await vacancyModel.findById(vacancyId);
  if (!vacancy) return res.status(404).json({ error: 'Vacancy not found' });

  const { positionsRequired, postingType, deadline, salaryScale, regulatoryDriver, category, priority,
    minimumExperienceYears, minimumEducationLevel, preferredFieldOfStudy,
    minimumAge, maximumAge, minimumFlyingHours, minimumDegreeClass, requiredExamGrades,
    jobPurpose, essentialRequirements, desirableRequirements, disqualifyingRequirements,
    generalKnowledge, specialSkills, desirableQualifications,
    location, employmentCategory, internalSalaryRange, recruiterNotes } = req.body;
  const fieldErrors = validateVacancyEditableFields({
    positionsRequired, postingType, deadline, employmentCategory, minimumAge, maximumAge, minimumFlyingHours, minimumDegreeClass
  }, { partial: true });
  const countOf = (list) => (Array.isArray(list) ? list.length : 0);
  const nextDesirable = normalizeDesirableRequirements(desirableRequirements) ?? vacancy.desirableRequirements;
  const nextDisqualifying = normalizeDisqualifyingRequirements(disqualifyingRequirements) ?? vacancy.disqualifyingRequirements;
  const questionError = screeningQuestionCountError(nextDesirable, nextDisqualifying,
    countOf(vacancy.desirableRequirements) + countOf(vacancy.disqualifyingRequirements));
  if (questionError) fieldErrors.push(questionError);
  // The age limits as they will stand - an edit may send only one of them,
  // which the validation above can't compare with the other.
  const ageAfter = (sent, stored) => (sent === undefined ? stored : (sent ? Number(sent) : null));
  const nextMinimumAge = ageAfter(minimumAge, vacancy.minimumAge);
  const nextMaximumAge = ageAfter(maximumAge, vacancy.maximumAge);
  const AGE_ORDER_ERROR = 'Minimum age cannot be greater than maximum age';
  if (nextMinimumAge && nextMaximumAge && nextMinimumAge > nextMaximumAge && !fieldErrors.includes(AGE_ORDER_ERROR)) {
    fieldErrors.push(AGE_ORDER_ERROR);
  }
  if (fieldErrors.length) return res.status(400).json({ errors: fieldErrors });

  if (vacancy.status === 'Rejected') return res.status(422).json({ error: 'A rejected vacancy can no longer be edited' });

  // Before approval the posting type is part of the draft. After it, a
  // change is a transition: Principal HR Officer+, audited, locked once made after the
  // deadline - transitionPostingType, never this HR Officer edit. The form
  // always sends the type, so the same value is just left alone.
  const drafting = ['PendingApproval', 'Returned'].includes(vacancy.status);
  if (postingType !== undefined && postingType !== vacancy.postingType && !drafting) {
    return res.status(409).json({
      error: 'This vacancy has been approved - change its posting type with "Change to ...", which a Principal HR Officer, Manager or Director makes',
      code: 'USE_POSTING_TYPE_TRANSITION'
    });
  }

  const data = {};
  if (postingType !== undefined && drafting) data.postingType = postingType;
  if (deadline !== undefined) data.deadline = parseDeadline(deadline);
  if (salaryScale !== undefined) data.salaryScale = salaryScale;
  if (regulatoryDriver !== undefined) data.regulatoryDriver = regulatoryDriver;
  if (category !== undefined) data.category = category;
  if (priority !== undefined) data.priority = priority;
  // FIXED - same gap as create(): these three were never editable either.
  // Worth being able to adjust before Begin Review fires, since screening
  // only runs at that point, not at vacancy creation.
  if (minimumExperienceYears !== undefined) data.minimumExperienceYears = minimumExperienceYears ? Number(minimumExperienceYears) : null;
  if (minimumEducationLevel !== undefined) data.minimumEducationLevel = minimumEducationLevel || null;
  if (preferredFieldOfStudy !== undefined) data.preferredFieldOfStudy = preferredFieldOfStudy || null;
  if (minimumAge !== undefined) data.minimumAge = minimumAge ? Number(minimumAge) : null;
  if (maximumAge !== undefined) data.maximumAge = maximumAge ? Number(maximumAge) : null;
  if (minimumFlyingHours !== undefined) data.minimumFlyingHours = minimumFlyingHours ? Number(minimumFlyingHours) : null;
  if (minimumDegreeClass !== undefined) data.minimumDegreeClass = minimumDegreeClass || null;
  const normalizedExamGrades = normalizeRequiredExamGrades(requiredExamGrades);
  if (normalizedExamGrades !== undefined) data.requiredExamGrades = normalizedExamGrades;
  if (jobPurpose !== undefined) data.jobPurpose = sanitizeJobDescription(jobPurpose);
  const normalizedEssential = normalizeStringList(essentialRequirements);
  if (normalizedEssential !== undefined) data.essentialRequirements = normalizedEssential;
  const normalizedDesirable = normalizeDesirableRequirements(desirableRequirements);
  if (normalizedDesirable !== undefined) data.desirableRequirements = normalizedDesirable;
  const normalizedDisqualifying = normalizeDisqualifyingRequirements(disqualifyingRequirements);
  if (normalizedDisqualifying !== undefined) data.disqualifyingRequirements = normalizedDisqualifying;
  const normalizedGeneralKnowledge = normalizeStringList(generalKnowledge);
  if (normalizedGeneralKnowledge !== undefined) data.generalKnowledge = normalizedGeneralKnowledge;
  const normalizedSpecialSkills = normalizeStringList(specialSkills);
  if (normalizedSpecialSkills !== undefined) data.specialSkills = normalizedSpecialSkills;
  const normalizedDesirableQualifications = normalizeStringList(desirableQualifications);
  if (normalizedDesirableQualifications !== undefined) data.desirableQualifications = normalizedDesirableQualifications;
  if (location !== undefined) data.location = location || null;
  if (employmentCategory !== undefined) data.employmentCategory = employmentCategory || null;
  if (internalSalaryRange !== undefined) data.internalSalaryRange = internalSalaryRange || null;
  if (recruiterNotes !== undefined) data.recruiterNotes = recruiterNotes || null;
  if (req.body.hiringManager !== undefined) {
    const parsed = hiringManagers.parseHiringManager(req.body.hiringManager);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    // Someone competing for the post can't be the one it is filled for.
    if (parsed.data.hiringManagerEmail && parsed.data.hiringManagerEmail !== vacancy.hiringManagerEmail
      && await conflictOfInterest.applicantAmong(vacancyId, [{ email: parsed.data.hiringManagerEmail }])) {
      return res.status(422).json({
        error: 'This person has applied for this vacancy, so they cannot be its hiring manager', code: 'HIRING_MANAGER_IS_APPLICANT'
      });
    }
    Object.assign(data, parsed.data);
  }

  if (positionsRequired !== undefined) {
    const n = Number(positionsRequired);
    const acceptedCount = await offerModel.countAccepted(vacancyId);
    if (n < acceptedCount) {
      return res.status(422).json({
        error: `Cannot reduce positions required below ${acceptedCount}, the number of offers already accepted for this vacancy`
      });
    }
    data.positionsRequired = n;
    if (n > vacancy.positionsRequired) {
      // More posts than before: within headcount, or an exception. Before
      // approval the approver authorises it; on a published vacancy only a
      // Director may raise it, which authorises it there and then.
      let exception;
      try {
        exception = await headcount.exceptionFor(vacancy.positionId, n, req.body.headcountExceptionReason, req.user.id, vacancyId);
      } catch (err) {
        return sendRequisitionError(res, err);
      }
      if (exception) {
        const approved = !['PendingApproval', 'Returned'].includes(vacancy.status);
        if (approved && (ROLE_RANK[req.user.role] || 0) < ROLE_RANK.Director) {
          return res.status(403).json({ error: 'Raising a published vacancy above the approved headcount needs a Director', code: 'HEADCOUNT_EXCEPTION_NEEDS_DIRECTOR' });
        }
        data.requisitionDetails = {
          ...(vacancy.requisitionDetails || {}),
          headcountException: approved
            ? { ...exception, authorisedById: req.user.id, authorisedByRole: req.user.role, authorisedAt: new Date().toISOString() }
            : exception
        };
      }
    }
  }

  // Moving the deadline of a vacancy candidates can already see - extending
  // or shortening it - needs a reason (FR-ATS-027). Before approval it's
  // just drafting.
  // Compared to the minute: the edit form sends the day and the closing
  // time, and re-saving an untouched form must not count as moving it (a
  // deadline from before closing times were kept is 23:59:59.999, which
  // the form shows as 23:59).
  const minuteOf = (d) => (d ? Math.floor(d.getTime() / 60000) : null);
  const deadlineMoved = data.deadline !== undefined && minuteOf(data.deadline) !== minuteOf(vacancy.deadline);
  const published = ['Open', 'PartiallyFilled', 'Filled', 'Closed'].includes(vacancy.status);
  const reason = reasonFrom(req.body);
  if (deadlineMoved && published && !reason) {
    return res.status(400).json({ error: 'Give a reason for changing the deadline of a published vacancy' });
  }
  if (deadlineMoved && reopensApplications(data.deadline) && await committeeAssessing(vacancyId)) {
    return res.status(409).json(COMMITTEE_ASSESSING);
  }

  let updated = await vacancyModel.update(vacancyId, data);
  // A different number of posts changes whether the vacancy is filled, and
  // a raised one is filled from the merit list's reserves.
  let promoted = [];
  if (data.positionsRequired !== undefined && data.positionsRequired !== vacancy.positionsRequired) {
    ({ promoted } = await workflow.rebalancePositions(vacancyId));
    updated = await vacancyModel.findById(vacancyId);
  }
  await audit.record({
    entityType: 'Vacancy', entityId: vacancyId,
    action: deadlineMoved && published
      ? (vacancy.deadline && data.deadline && data.deadline > vacancy.deadline ? 'Vacancy deadline extended' : 'Vacancy deadline changed')
      : 'Vacancy edited',
    actor: audit.actorFrom(req), before: vacancy, after: updated, fields: [...Object.keys(data), 'status'], comment: reason,
    details: promoted.length ? { promotedApplicationIds: promoted.map((a) => a.id) } : undefined
  });
  res.json(promoted.length ? { ...updated, promotedApplicationIds: promoted.map((a) => a.id) } : updated);
}

// A comment is mandatory wherever an approver says no, and when a vacancy
// is closed or its published deadline moved (BR-ATS-07, FR-ATS-027).
const MIN_REASON_LENGTH = 3;
const MAX_REASON_LENGTH = 2000;
function reasonFrom(body) {
  const text = typeof body?.reason === 'string' ? body.reason.trim().slice(0, MAX_REASON_LENGTH) : '';
  return text.length >= MIN_REASON_LENGTH ? text : null;
}

// Loads the vacancy for an approver's decision; answers and returns null
// if it isn't awaiting approval.
async function loadPendingApproval(req, res, verb) {
  const vacancyId = Number(req.params.id);
  const vacancy = await vacancyModel.findById(vacancyId);
  if (!vacancy) { res.status(404).json({ error: 'Vacancy not found' }); return null; }
  if (vacancy.status !== 'PendingApproval') {
    res.status(422).json({ error: `Only a vacancy awaiting approval can be ${verb}` });
    return null;
  }
  return vacancy;
}

function describeVacancy(vacancy) {
  return `${vacancy.jobRef} (${vacancy.title})`;
}

// A vacancy waiting for approval: its approvers (Principal HR Officers,
// Managers and Directors,
// not whoever raised it) are told by email and in-app.
async function askForApproval(vacancy, req, how) {
  const exceptions = vacancy.requisitionDetails || {};
  const needs = [
    exceptions.headcountException && !exceptions.headcountException.authorisedById ? 'a Director (it is above the approved headcount)' : null,
    exceptions.jdException && !exceptions.jdException.authorisedById ? 'the job description exception authorised' : null
  ].filter(Boolean);
  await approvalNotices.notifyApprovers('vacancy', {
    taskId: vacancy.id,
    vacancyId: vacancy.id,
    excludeIds: [vacancy.createdById, req.user.id],
    message: `${req.user.name || 'HR'} ${how} vacancy ${describeVacancy(vacancy)} for approval.${needs.length ? ` It needs ${needs.join(' and ')}.` : ''}`
  });
}

// Notices are a side effect of a decision that already committed.
async function notifySafely(recipientId, taskType, taskId, message) {
  try {
    await notify(recipientId, taskType, taskId, message);
  } catch (err) {
    console.error(`Failed to send ${taskType} notice for vacancy ${taskId}:`, err);
  }
}

// PATCH /api/vacancies/:id/return - Principal HR Officer+ sends a vacancy awaiting
// approval back to HR with what needs to change. HR edits it and
// resubmits it (below); the edits and the comment are in its history.
async function returnForRevision(req, res) {
  const vacancy = await loadPendingApproval(req, res, 'returned');
  if (!vacancy) return;
  const reason = reasonFrom(req.body);
  if (!reason) return res.status(400).json({ error: 'Say what needs to change before this vacancy can be approved' });

  const now = new Date();
  const result = await vacancyModel.updateIfStatus(vacancy.id, 'PendingApproval', { status: 'Returned', returnedAt: now, returnReason: reason });
  if (result.count === 0) return res.status(409).json({ error: 'This vacancy was already updated - please refresh and try again' });
  await slaModel.resolveEscalations('VacancyApproval', vacancy.id);
  await audit.record({
    entityType: 'Vacancy', entityId: vacancy.id, action: 'Vacancy returned for revision', actor: audit.actorFrom(req),
    before: vacancy, after: { status: 'Returned' }, fields: ['status'], comment: reason
  });
  await notifySafely(vacancy.createdById, 'VacancyReturned', vacancy.id,
    `${describeVacancy(vacancy)} was returned for revision: ${reason}. Edit it and resubmit it for approval.`);
  broadcastDashboardEvent('VacancyReturned', { vacancyId: vacancy.id });
  res.json(await vacancyModel.findById(vacancy.id));
}

// PATCH /api/vacancies/:id/reject - Principal HR Officer+ refuses a vacancy outright.
// Final: a rejected vacancy can't be resubmitted or approved.
async function reject(req, res) {
  const vacancy = await loadPendingApproval(req, res, 'rejected');
  if (!vacancy) return;
  const reason = reasonFrom(req.body);
  if (!reason) return res.status(400).json({ error: 'A reason is required to reject a vacancy' });

  const result = await vacancyModel.updateIfStatus(vacancy.id, 'PendingApproval', {
    status: 'Rejected', rejectedAt: new Date(), rejectionReason: reason
  });
  if (result.count === 0) return res.status(409).json({ error: 'This vacancy was already updated - please refresh and try again' });
  await slaModel.resolveEscalations('VacancyApproval', vacancy.id);
  await audit.record({
    entityType: 'Vacancy', entityId: vacancy.id, action: 'Vacancy rejected', actor: audit.actorFrom(req),
    before: vacancy, after: { status: 'Rejected' }, fields: ['status'], comment: reason
  });
  await notifySafely(vacancy.createdById, 'VacancyRejected', vacancy.id,
    `${describeVacancy(vacancy)} was rejected: ${reason}`);
  await hiringManagers.notify(vacancy, 'closed', { reason: `it was not approved for advertising (${reason})` });
  broadcastDashboardEvent('VacancyRejected', { vacancyId: vacancy.id });
  res.json(await vacancyModel.findById(vacancy.id));
}

// PATCH /api/vacancies/:id/resubmit - HR puts a returned vacancy back for
// approval once it has been revised. The approval clock restarts.
async function resubmit(req, res) {
  const vacancyId = Number(req.params.id);
  const vacancy = await vacancyModel.findById(vacancyId);
  if (!vacancy) return res.status(404).json({ error: 'Vacancy not found' });
  if (vacancy.status !== 'Returned') return res.status(422).json({ error: 'Only a returned vacancy can be resubmitted' });
  if (vacancy.deadline && vacancy.deadline < new Date()) {
    return res.status(422).json({ error: 'This vacancy\'s deadline has already passed - extend the deadline before resubmitting it' });
  }

  const result = await vacancyModel.updateIfStatus(vacancyId, 'Returned', { status: 'PendingApproval', approvalRequestedAt: new Date() });
  if (result.count === 0) return res.status(409).json({ error: 'This vacancy was already updated - please refresh and try again' });
  await audit.record({
    entityType: 'Vacancy', entityId: vacancyId, action: 'Vacancy resubmitted for approval', actor: audit.actorFrom(req),
    before: vacancy, after: { status: 'PendingApproval' }, fields: ['status'], comment: reasonFrom(req.body)
  });
  await askForApproval(vacancy, req, 'revised and resubmitted');
  broadcastDashboardEvent('VacancyPendingApproval', { vacancyId });
  res.json(await vacancyModel.findById(vacancyId));
}

// PATCH /api/vacancies/:id/close - takes a vacancy off the jobs board (the
// "unpublish" of FR-ATS-027). A closed vacancy can be re-opened through
// approve(). The reason is required and kept on the row and in the history.
const CLOSABLE_STATUSES = ['PendingApproval', 'Open', 'PartiallyFilled', 'Filled'];

// Closing a vacancy that was published needs evidence it was advertised
// (multipart `evidence`, up to 5 files, optional `evidenceNote`): a scanned
// newspaper advert, a job board screenshot, for an internal one the
// noticeboard advert or the HR Pulse email - 400 ADVERT_EVIDENCE_REQUIRED
// without, unless some is already on file (a vacancy closed before and
// re-opened). One awaiting approval was never advertised, so needs none.
// The files are kept only if the vacancy closes; otherwise they are removed
// (the browser sends them again with the answer to a 409).
async function close(req, res) {
  const files = (req.files || []).map((f) => ({ fileUrl: fileUrl(f), originalName: f.originalname.slice(0, 190) }));
  const stored = { done: false };
  try {
    await closeVacancy(req, res, files, stored);
  } finally {
    if (!stored.done) await removeUploads(files.map((f) => f.fileUrl));
  }
}

function evidenceNoteFrom(body) {
  const note = typeof body?.evidenceNote === 'string' ? body.evidenceNote.trim() : '';
  return note ? note.slice(0, 500) : null;
}

async function closeVacancy(req, res, files, stored) {
  const vacancyId = Number(req.params.id);
  const vacancy = await vacancyModel.findById(vacancyId);
  if (!vacancy) return res.status(404).json({ error: 'Vacancy not found' });

  if (vacancy.status === 'Closed') {
    return res.status(422).json({ error: 'This vacancy is already closed' });
  }
  if (!CLOSABLE_STATUSES.includes(vacancy.status)) {
    return res.status(422).json({ error: `A ${vacancy.status.toLowerCase()} vacancy cannot be closed` });
  }
  const reason = reasonFrom(req.body);
  if (!reason) return res.status(400).json({ error: 'A reason is required to close a vacancy' });
  // Every EXCO decision on the vacancy needs EXCO's minute first (17 Dec 2026).
  const missingMinutes = await excoDecisions.missingMinutes(vacancyId);
  if (missingMinutes.length) {
    return res.status(409).json({
      error: `Attach EXCO's minute first - missing for: ${missingMinutes.map((m) => m.label).join('; ')}`,
      code: 'EXCO_MINUTE_MISSING', missing: missingMinutes
    });
  }
  const advertised = vacancy.status !== 'PendingApproval';
  if (advertised && !files.length && !(await advertEvidence.countByVacancy(vacancyId))) {
    return res.status(400).json({
      error: 'Attach evidence that the vacancy was advertised - a scanned newspaper advert, a job board screenshot, or for an internal vacancy the noticeboard advert or the HR Pulse email',
      code: 'ADVERT_EVIDENCE_REQUIRED'
    });
  }

  // People still in it? Then closing has to say what becomes of them
  // (vacancyClosureService): `inFlight` 'continue' only takes the advert
  // down, 'end' stops the recruitment and tells everyone.
  const inFlight = req.body?.inFlight;
  if (inFlight !== undefined && !['continue', 'end'].includes(inFlight)) {
    return res.status(400).json({ error: 'inFlight must be "continue" or "end"' });
  }
  const inProgress = await closure.inProgress(vacancyId);
  if (inProgress.any && !inFlight) {
    return res.status(409).json({
      error: 'This vacancy still has applicants in progress - say whether selection continues from them, or the recruitment ends here',
      code: 'VACANCY_HAS_WORK_IN_PROGRESS', inProgress
    });
  }
  const ending = inFlight === 'end' && inProgress.any;

  let ended = null;
  if (ending) {
    try {
      ended = await closure.endRecruitment(vacancy, vacancy.status, reason, req.user.id);
    } catch (err) {
      return sendError(res, err);
    }
    if (ended.conflict) return res.status(409).json({ error: 'This vacancy was already updated - please refresh and try again' });
  } else {
    const result = await vacancyModel.updateIfStatus(vacancyId, vacancy.status, { status: 'Closed', closedAt: new Date(), closeReason: reason });
    if (result.count === 0) return res.status(409).json({ error: 'This vacancy was already updated - please refresh and try again' });
  }
  if (files.length) {
    await advertEvidence.createMany(vacancyId, files, evidenceNoteFrom(req.body), req.user.id);
    stored.done = true;
  }
  if (vacancy.status === 'PendingApproval') await slaModel.resolveEscalations('VacancyApproval', vacancyId);
  await audit.record({
    entityType: 'Vacancy', entityId: vacancyId,
    action: ending ? 'Vacancy closed and recruitment ended' : inProgress.any ? 'Vacancy closed (selection continues)' : 'Vacancy closed',
    actor: audit.actorFrom(req),
    before: vacancy, after: { status: 'Closed' }, fields: ['status'], comment: reason,
    ...(ended || files.length ? { details: {
      ...(ended ? { applicationsClosed: ended.applications.length, offersWithdrawn: ended.offers.length } : {}),
      ...(files.length ? { advertEvidence: files.map((f) => f.originalName) } : {})
    } } : {})
  });
  if (ended) await closure.afterEnded(vacancy, ended, reason, audit.actorFrom(req));
  // Closed with nobody left in progress: the job is over, so those
  // rejected along the way are thanked now (heldRegretService). While
  // selection continues from the applicants, they wait.
  else if (!inProgress.any) await heldRegrets.release(vacancy, 'closed', audit.actorFrom(req));
  await hiringManagers.notify(vacancy, ending ? 'recruitmentEnded' : 'closed', { reason });
  broadcastDashboardEvent('VacancyClosed', { vacancyId });
  res.json({
    ...(await vacancyModel.findById(vacancyId)),
    ...(ended ? { recruitmentEnded: { applicationsClosed: ended.applications.length, offersWithdrawn: ended.offers.length } } : {})
  });
}

// GET /api/vacancies/:id/held-regrets - how many unsuccessful candidates
// are still to be thanked (they are told once the job is closed).
async function heldRegretCount(req, res) {
  const vacancyId = Number(req.params.id);
  const vacancy = await vacancyModel.findById(vacancyId);
  if (!vacancy) return res.status(404).json({ error: 'Vacancy not found' });
  res.json({ held: await heldRegrets.countHeld(vacancyId) });
}

// POST /api/vacancies/:id/held-regrets - a Principal HR Officer sends the
// held thank-yous now (audited on each application, "Regret sent by HR").
async function sendHeldRegrets(req, res) {
  const vacancyId = Number(req.params.id);
  const vacancy = await vacancyModel.findById(vacancyId);
  if (!vacancy) return res.status(404).json({ error: 'Vacancy not found' });
  const sent = await heldRegrets.release(vacancy, 'hr', audit.actorFrom(req));
  if (sent) broadcastDashboardEvent('ApplicationUpdated', { vacancyId });
  res.json({ sent, held: await heldRegrets.countHeld(vacancyId) });
}

// POST /api/vacancies/:id/advert-evidence - more evidence of the advert
// (another newspaper, another job board), on a vacancy that was published.
// Multipart `evidence` (1-5 files) + optional `evidenceNote`.
async function addAdvertEvidence(req, res) {
  const files = (req.files || []).map((f) => ({ fileUrl: fileUrl(f), originalName: f.originalname.slice(0, 190) }));
  let kept = false;
  try {
    const vacancyId = Number(req.params.id);
    const vacancy = await vacancyModel.findById(vacancyId);
    if (!vacancy) return res.status(404).json({ error: 'Vacancy not found' });
    if (['PendingApproval', 'Returned', 'Rejected'].includes(vacancy.status)) {
      return res.status(422).json({ error: 'This vacancy was never advertised' });
    }
    if (!files.length) return res.status(400).json({ error: 'Attach at least one file', code: 'ADVERT_EVIDENCE_REQUIRED' });
    await advertEvidence.createMany(vacancyId, files, evidenceNoteFrom(req.body), req.user.id);
    kept = true;
    await audit.record({
      entityType: 'Vacancy', entityId: vacancyId, action: 'Advert evidence added', actor: audit.actorFrom(req),
      comment: evidenceNoteFrom(req.body), details: { advertEvidence: files.map((f) => f.originalName) }
    });
    res.status(201).json(await vacancyModel.findByIdForStaff(vacancyId));
  } finally {
    if (!kept) await removeUploads(files.map((f) => f.fileUrl));
  }
}

// SIMPLIFIED from the 5-tier flow (create -> Senior HR Officer review ->
// Principal HR Officer approve) to 2-tier: HR Officer creates, then
// either the Manager or Director role approves directly - no review step
// exists in this flow at all. Both can approve (matching real-world "MHRA
// or DHRA" practice); approvedByRole records which one specifically
// acted, so the audit trail is unambiguous even if that person's role
// changes later (the same principle already used for Vacancy.title and
// ApplicationSnapshot - a historical fact must reflect what was true at
// the time, not what is true now).
// A Director's authority through an active delegation (the route itself
// is Manager+).
async function actsAsDirector(req) {
  const delegationModel = require('../models/delegationModel');
  const delegation = await delegationModel.findActiveForDelegate(req.user.id, new Date());
  if (delegation && (ROLE_RANK[delegation.delegator.role] || 0) >= ROLE_RANK.Director) {
    await delegationModel.logUsage(delegation.id, `${req.method} ${req.originalUrl} (headcount exception)`);
    req.actingAsDelegateFor = delegation.delegatorId;
    return true;
  }
  return false;
}

const VACANCY_CHANGED = {
  error: 'This vacancy has changed since you opened it - refresh, review it again and then approve',
  code: 'VACANCY_CHANGED'
};
// An approver's "the version I reviewed": null when not sent, false when
// not a date.
function versionSeen(value) {
  if (value === undefined || value === null || value === '') return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? false : d;
}

async function approve(req, res) {
  const vacancyId = Number(req.params.id);
  const vacancy = await vacancyModel.findById(vacancyId);
  if (!vacancy) return res.status(404).json({ error: 'Vacancy not found' });

  // Re-opening a previously Closed vacancy is still allowed - the one
  // legitimate reuse of this endpoint beyond first approval. A Returned
  // vacancy must be resubmitted first; a Rejected one is final.
  if (!['PendingApproval', 'Closed'].includes(vacancy.status)) {
    const why = vacancy.status === 'Returned' ? 'It was returned for revision - HR needs to resubmit it first'
      : vacancy.status === 'Rejected' ? 'It was rejected' : 'It does not need approval right now';
    return res.status(422).json({ error: `This vacancy can't be approved. ${why}.` });
  }
  // Principal HR Officers approve new vacancies; re-opening a closed one
  // stays with a Manager or Director (own role or delegation).
  if (vacancy.status === 'Closed' && !(await hasRankOrDelegation(req, 'Manager'))) {
    return res.status(403).json({ error: 'Only a Manager or Director can re-open a closed vacancy', code: 'REOPEN_NEEDS_MANAGER' });
  }
  // The version the approver reviewed (the vacancy's updatedAt as they saw
  // it). When sent, approval applies only to that version - an edit since
  // is refused, never approved unseen. Checked again in the write below.
  const seen = versionSeen(req.body?.expectedUpdatedAt);
  if (seen === false) return res.status(400).json({ error: 'expectedUpdatedAt must be a date' });
  if (seen && vacancy.updatedAt && seen.getTime() !== new Date(vacancy.updatedAt).getTime()) {
    return res.status(409).json(VACANCY_CHANGED);
  }
  // Approving (or re-opening) a vacancy whose deadline has already passed
  // would publish it in a state that can never accept an application -
  // candidates are blocked from applying the moment the deadline lapses
  // (see the "deadline passed" handling in applicationEligibility.js),
  // regardless of Vacancy.status. HR needs to push the deadline out first.
  if (vacancy.deadline && vacancy.deadline < new Date()) {
    return res.status(422).json({ error: 'This vacancy\'s deadline has already passed - extend the deadline before approving it' });
  }

  try {
    await workflow.assertNotSelfApproval(vacancyId, workflow.actingIds(req));
  } catch (err) {
    return sendError(res, err, 422);
  }

  // FR-ATS-018: created on a job description that isn't approved - the
  // approver authorises that exception explicitly, and it is recorded.
  const jdException = vacancy.requisitionDetails?.jdException;
  const needsJdAuthorisation = jdException && !jdException.authorisedAt;
  if (needsJdAuthorisation && req.body?.authoriseJdException !== true) {
    return res.status(422).json({
      error: `This vacancy was created on a job description that is not approved (reason given: ${jdException.reason}). `
        + 'Approving it authorises that exception - confirm to go ahead.',
      code: 'JD_EXCEPTION_NOT_AUTHORISED'
    });
  }

  // FR-ATS-006: more posts than the approved headcount leaves - only a
  // Director authorises that, explicitly.
  const headcountException = vacancy.requisitionDetails?.headcountException;
  const needsHeadcountAuthorisation = headcountException && !headcountException.authorisedAt;
  if (needsHeadcountAuthorisation) {
    if ((ROLE_RANK[req.user.role] || 0) < ROLE_RANK.Director && !(await actsAsDirector(req))) {
      return res.status(403).json({
        error: `This vacancy is above the approved headcount (reason given: ${headcountException.reason}) - a Director must approve it.`,
        code: 'HEADCOUNT_EXCEPTION_NEEDS_DIRECTOR'
      });
    }
    // actsAsDirector may only now have brought a delegation into play.
    try {
      await workflow.assertNotSelfApproval(vacancyId, workflow.actingIds(req));
    } catch (err) {
      return sendError(res, err, 422);
    }
    if (req.body?.authoriseHeadcountException !== true) {
      return res.status(422).json({
        error: `This vacancy asks for ${headcountException.requested} post(s) where the approved headcount left ${headcountException.available} `
          + `(reason given: ${headcountException.reason}). Approving it authorises that exception - confirm to go ahead.`,
        code: 'HEADCOUNT_EXCEPTION_NOT_AUTHORISED'
      });
    }
  }
  // The advert lists requirements but nothing is checked when candidates
  // apply, so anyone can: the approver is told and confirms. First approval
  // only - a vacancy being re-opened was looked at then.
  if (vacancy.status === 'PendingApproval' && (vacancy.essentialRequirements || []).length > 0
    && !screensApplicants(vacancy) && req.body?.acknowledgeNoScreening !== true) {
    return res.status(422).json({
      error: 'The advert lists essential requirements, but none of them is checked when candidates apply - no minimum '
        + 'education, experience or age and no screening question is set - so anyone will be able to apply. '
        + 'Approve anyway, or return it to HR to add them.',
      code: 'NO_SCREENING_CRITERIA'
    });
  }
  const stamp = { authorisedById: req.user.id, authorisedByRole: req.user.role, authorisedAt: new Date().toISOString() };

  const result = await vacancyModel.updateIfStatus(vacancyId, vacancy.status, {
    status: 'Open', approvedAt: new Date(), approvedById: req.user.id,
    approvedByRole: req.user.role, // the role snapshot itself
    ...(needsJdAuthorisation || needsHeadcountAuthorisation ? {
      requisitionDetails: {
        ...vacancy.requisitionDetails,
        ...(needsJdAuthorisation ? { jdException: { ...jdException, ...stamp } } : {}),
        ...(needsHeadcountAuthorisation ? { headcountException: { ...headcountException, ...stamp } } : {})
      }
    } : {})
  }, seen ? { updatedAt: seen } : {});
  if (result.count === 0) return res.status(409).json(seen ? VACANCY_CHANGED : { error: 'This vacancy was already updated - please refresh and try again' });
  const updated = await vacancyModel.findById(vacancyId);

  // VacancyApproval can now be tracked and escalated by the SLA checker,
  // since approvedAt finally gives it a clean "resolved" signal.
  await slaModel.resolveEscalations('VacancyApproval', vacancyId);
  await audit.record({
    entityType: 'Vacancy', entityId: vacancyId,
    action: vacancy.status === 'Closed' ? 'Vacancy re-opened' : 'Vacancy approved', actor: audit.actorFrom(req),
    before: vacancy, after: updated, fields: ['status'],
    ...(needsJdAuthorisation || needsHeadcountAuthorisation ? {
      comment: [
        needsJdAuthorisation && `Authorised the exception for an unapproved job description: ${jdException.reason}`,
        needsHeadcountAuthorisation && `Authorised going above the approved headcount: ${headcountException.reason}`
      ].filter(Boolean).join(' ')
    } : {})
  });

  await hiringManagers.notify(updated, 'published');
  if (vacancy.status === 'PendingApproval') await requesterNotices.vacancyApproved(updated, req);
  broadcastDashboardEvent('VacancyApproved', { vacancyId });
  res.json(updated);
}

// Internal <-> External transition, bidirectional. Restricted to
// Manager/Director at the route level (the same tier as approve() -
// their being the only ones who can call this at all IS the required
// approval, the same way a single Manager/Director action already
// constitutes approval elsewhere; there is no separate propose-then-
// approve chain for this). Every transition is audited: who, when, what
// role they held, and what the value was immediately before - paired
// with an AuditLog entry (workflow.logVacancyPostingTypeTransition) for a
// full history if a vacancy transitions more than once.
async function transitionPostingType(req, res) {
  const vacancyId = Number(req.params.id);
  const { postingType, deadline } = req.body;

  if (!['Internal', 'External'].includes(postingType)) {
    return res.status(400).json({ error: 'Posting type must be Internal or External' });
  }

  const vacancy = await vacancyModel.findById(vacancyId);
  if (!vacancy) return res.status(404).json({ error: 'Vacancy not found' });

  // Locked once a transition has already been made while the deadline had
  // already passed - see the schema comment on postingTypeLocked. A
  // pre-deadline transition never sets this, so this vacancy can still
  // flip back and forth freely up until the first post-deadline one.
  if (vacancy.postingTypeLocked) {
    return res.status(422).json({ error: "This vacancy's posting type is locked and can no longer be changed" });
  }
  if (!['Open', 'PartiallyFilled'].includes(vacancy.status)) {
    return res.status(422).json({ error: 'Only an actively open vacancy can transition posting type' });
  }
  if (vacancy.postingType === postingType) {
    return res.status(422).json({ error: `This vacancy is already ${postingType}` });
  }

  // Every transition prompts HR (client-side) to extend the deadline or
  // leave it as-is. Only re-validate "not in the past" when it's actually
  // being changed - re-sending the vacancy's own already-past deadline
  // unchanged (the "kept as is" choice) must still be accepted.
  // Compared to the minute, as the form sends it (a deadline from before
  // closing times were kept is 23:59:59.999, sent back as 23:59).
  const minuteOf = (d) => (d ? Math.floor(d.getTime() / 60000) : null);
  const newDeadline = deadline !== undefined ? parseDeadline(deadline) : undefined;
  const deadlineChanged = newDeadline !== undefined && minuteOf(newDeadline) !== minuteOf(vacancy.deadline);
  if (deadlineChanged) {
    const fieldErrors = validateVacancyEditableFields({ deadline });
    if (fieldErrors.length) return res.status(400).json({ errors: fieldErrors });
    if (reopensApplications(newDeadline) && await committeeAssessing(vacancyId)) {
      return res.status(409).json(COMMITTEE_ASSESSING);
    }
  }

  // Read before any deadline change this same request makes - a
  // transition that itself extends a passed deadline still counts as
  // "made while the deadline had passed" and locks the vacancy.
  const wasDeadlinePassed = vacancy.deadline && vacancy.deadline < new Date();

  // Deliberately NOT regenerating jobRef's INT/EXT segment - jobRef is
  // generated once at creation and never changes, an existing hard rule
  // kept consistent here rather than carved out as a special case.
  //
  // Deliberately NOT touching existing Application rows either - a
  // candidate who already applied under the old posting type remains a
  // valid applicant in the same pool. Nothing in the shortlisting or
  // ranking path re-checks posting-type eligibility after submission;
  // that check only ever runs once, at the moment of submission itself.
  const updated = await vacancyModel.update(vacancyId, {
    postingType,
    postingTypePreviousValue: vacancy.postingType,
    postingTypeChangedAt: new Date(),
    postingTypeChangedById: req.user.id,
    postingTypeChangedByRole: req.user.role,
    postingTypeLocked: wasDeadlinePassed ? true : vacancy.postingTypeLocked,
    ...(deadlineChanged ? { deadline: newDeadline } : {})
  });

  await workflow.logVacancyPostingTypeTransition(vacancyId, vacancy.postingType, postingType, req.user.id);
  if (deadlineChanged) {
    await audit.record({
      entityType: 'Vacancy', entityId: vacancyId, action: 'Vacancy edited', actor: audit.actorFrom(req),
      before: vacancy, after: updated, fields: ['deadline', 'postingTypeLocked']
    });
  }

  res.json(updated);
}

// candidateType comes from a verified JWT (req.user, set only by
// optionalAuthenticate if a valid token was presented), never from a
// client-supplied query string - closes the access-control gap found
// during the original edge-case review. Default is the safe (External)
// filter unless a genuinely verified Internal candidate says otherwise.
// CHANGED - strict bidirectional match, not just a one-way block.
// PostingType.Open no longer exists, so a vacancy is now always exactly
// Internal or External, never both - an Internal (staff) account only
// ever sees Internal vacancies; an External account only ever sees
// External ones. This is the same rule submit()/saveDraft() enforce at
// application time (see applicationEligibility.js) - a candidate can
// never even see a vacancy they wouldn't be allowed to apply to.
// A deadline-passed vacancy is still returned here, deliberately - the
// frontend tags it "Closed" and swaps its Apply button for a "Download job
// details" one (still-visible advert, no more new applications), rather
// than the listing hiding it outright. Vacancy.status is never mutated
// just because a deadline lapsed (see its own comment: status reflects
// fill-count, not time) - a manually status:Closed/Filled vacancy is a
// separate, unrelated case still excluded by the status filter below.
async function listPublic(req, res) {
  const vacancies = await vacancyModel.findManyWithDetails({
    status: { in: PUBLIC_STATUSES },
    postingType: viewerPostingType(req.user)
  });
  res.json(vacancies.map(toPublicVacancy));
}

// Not scoped by department. Every account that can reach this route (any
// staff role, gated at HR_Officer+ in routes/vacancies.js) is a member of
// the same DHRA HR team - they aren't department-specific business
// partners siloed to one department's hiring, they're the ones who
// create and manage vacancies across the whole organisation. An earlier
// version scoped this by req.user.departmentId, which was wrong for that
// reason (and, before that, by Department.name string-matching, which
// was wrong for a different reason - "CWG" recurs under five different
// directorates). Both are gone; every staff member sees every vacancy.
async function listForAdmin(req, res) {
  const vacancies = await vacancyModel.findManyForAdmin({});
  // A vacancy the viewer applied for isn't theirs to run (conflictOfInterestService).
  const conflicted = await conflictOfInterest.conflictedVacancyIds(req);
  const visible = conflicted.length ? vacancies.filter((v) => !conflicted.includes(v.id)) : vacancies;
  // Each with where it is in the process and who it is waiting on
  // (vacancyProgressService) - the Stage and Waiting on columns.
  const progress = await vacancyProgress.progressFor(visible);
  res.json(visible.map((v) => ({ ...v, progress: progress.get(v.id) || null })));
}

// GET /api/vacancies/:id/progress - the step bar and Next step box on a
// vacancy's page (guardVacancy has already refused a conflicted viewer).
async function progress(req, res) {
  const vacancyId = Number(req.params.id);
  if (!Number.isInteger(vacancyId)) return res.status(404).json({ error: 'Not found' });
  const vacancy = await vacancyModel.findById(vacancyId);
  if (!vacancy) return res.status(404).json({ error: 'Not found' });
  const map = await vacancyProgress.progressFor([vacancy]);
  res.json(map.get(vacancy.id));
}

// Shared by staff (VacancyDetail.jsx, ApplicationManagement.jsx - via
// staffApiClient, which always attaches a staff Bearer token) and
// candidates/guests (ApplyForm.jsx, the public JobDetails.jsx).
//
// Staff see every vacancy in full. Anyone else sees a vacancy only when
// listPublic would list it for them (same statuses, same posting-type
// rule), or when they are a candidate who already has an application on
// it - so a candidate can still open the advert for something they
// applied to after it closes, fills, or has its posting type transitioned.
// Everything else is a plain 404, not a 403, so vacancy ids can't be
// probed to learn which unapproved or other-audience vacancies exist.
// Previously this returned any vacancy by id to anyone, including
// PendingApproval ones and Internal ones to anonymous visitors.
async function getOne(req, res) {
  const vacancyId = Number(req.params.id);
  if (!Number.isInteger(vacancyId)) return res.status(404).json({ error: 'Not found' });
  const staff = req.user?.type === 'staff';
  // Staff also see who raised and approved it ("Raised by" on the vacancy
  // page and the approval review); candidates and guests never get those.
  const vacancy = staff ? await vacancyModel.findByIdForStaff(vacancyId) : await vacancyModel.findByIdWithDetails(vacancyId);
  if (!vacancy) return res.status(404).json({ error: 'Not found' });
  if (staff) {
    try {
      await conflictOfInterest.assertNotApplicant(req, vacancyId);
    } catch (err) {
      return res.status(err.status).json({ error: err.message, code: err.code });
    }
    return res.json(vacancy);
  }

  const listedForViewer = PUBLIC_STATUSES.includes(vacancy.status)
    && vacancy.postingType === viewerPostingType(req.user);
  if (!listedForViewer) {
    const ownApplication = req.user?.type === 'candidate'
      ? await applicationModel.findFirst({ vacancyId, candidateId: req.user.id })
      : null;
    if (!ownApplication) return res.status(404).json({ error: 'Not found' });
  }
  res.json(toPublicVacancy(vacancy));
}

async function listApplications(req, res) {
  const vacancyId = Number(req.params.id);
  if (!Number.isInteger(vacancyId)) return res.status(400).json({ error: 'Invalid vacancy id' });
  const applications = await applicationModel.findByVacancy(vacancyId);
  await accessLog.record(req, { action: 'Viewed the applicants', vacancyId, candidateIds: applications.map((a) => a.candidateId) });
  res.json(await duplicateApplicants.annotate(applications));
}

async function saveRanking(req, res) {
  const vacancyId = Number(req.params.id);
  const { applicationIds, applicationRankVersions } = req.body;

  if (!Array.isArray(applicationIds) || applicationIds.length === 0 || !applicationIds.every(Number.isInteger)) {
    return res.status(400).json({ error: 'applicationIds must be a non-empty array of application ids' });
  }
  const uniqueIds = [...new Set(applicationIds)];
  if (uniqueIds.length !== applicationIds.length) {
    return res.status(400).json({ error: 'applicationIds contains a duplicate application id' });
  }
  // applicationRankVersions: { [applicationId]: rankVersion } - the version
  // of every application the client's own copy of the ranking was built
  // from. Required (not optional) so there's no silent bypass path - every
  // id in applicationIds must have a corresponding integer version.
  if (typeof applicationRankVersions !== 'object' || applicationRankVersions === null
    || !uniqueIds.every((id) => Number.isInteger(applicationRankVersions[id]))) {
    return res.status(400).json({ error: 'applicationRankVersions must include an integer rankVersion for every application id' });
  }

  const vacancy = await vacancyModel.findById(vacancyId);
  if (!vacancy) return res.status(404).json({ error: 'Vacancy not found' });
  // A vacancy with a shortlisting committee takes its interview shortlist
  // from the committee's ranking (shortlistCommitteeController.propose),
  // which HR cannot reorder.
  if (await prisma.shortlistExercise.findUnique({ where: { vacancyId } })) {
    return res.status(409).json({ error: 'This vacancy is shortlisted by its committee - propose the shortlist from the committee ranking' });
  }

  // Every id must actually belong to this vacancy - without this, a
  // crafted/stale request could rank an application that belongs to a
  // completely different vacancy (assertCanShortlist only checks internal-
  // verification status, not vacancy ownership).
  const owned = await prisma.application.findMany({ where: { id: { in: uniqueIds }, vacancyId }, select: { id: true, rankVersion: true } });
  if (owned.length !== uniqueIds.length) {
    return res.status(400).json({ error: 'One or more application ids do not belong to this vacancy' });
  }
  // Optimistic-concurrency check - if any application's rankVersion has
  // moved on since the client loaded it (another HR user's ranking write,
  // a shortlist() call, anything), the whole batch is rejected rather than
  // silently overwriting a ranking decision made after this client's load.
  const staleApp = owned.find((a) => a.rankVersion !== applicationRankVersions[a.id]);
  if (staleApp) {
    return res.status(409).json({ error: 'The ranking has changed since you loaded it - please refresh and try again' });
  }

  const rankData = [];
  for (let i = 0; i < applicationIds.length; i++) {
    const appId = applicationIds[i];
    try {
      await workflow.assertCanShortlist(appId);
    } catch (err) {
      // Only prefix a genuine business-rule message with the application id;
      // a masked infrastructure error (e.g. database unreachable) goes out as-is.
      const { status, message } = classifyError(err, 422);
      if (status >= 500) return sendError(res, err, 422);
      return res.status(status).json({ error: `Application ${appId}: ${message}` });
    }
    rankData.push({ id: appId, rank: i + 1 });
  }

  // Lands at ShortlistProposed, not Shortlisted - same propose/approve
  // split as applicationController.shortlist. This batch only becomes the
  // vacancy's effective shortlist once a Principal HR Officer+ (who didn't
  // propose it) approves it via applicationController.approveShortlist,
  // which is also the point candidates are notified and interview
  // scheduling unlocks. Re-ranking an already-Shortlisted application (e.g.
  // reordering after a prior approval) demotes it back to
  // ShortlistProposed, requiring fresh approval - the rank/listStatus
  // changed, so the prior approval no longer covers it.
  //
  // All-or-nothing - a plain Promise.all of independent updates could leave
  // the ranking half-committed if one write failed partway through (e.g. a
  // row deleted between the guard check above and the write itself).
  const results = await prisma.$transaction(
    rankData.map(({ id, rank }) =>
      prisma.application.update({
        where: { id },
        data: {
          // listStatus: null - Primary/Reserve is decided after the
          // interviews, on the merit list (meritListService), not here.
          rank, listStatus: null, status: 'ShortlistProposed', rankVersion: { increment: 1 },
          shortlistProposedAt: new Date(), shortlistProposedById: req.user.id
        }
      })
    )
  );
  await audit.recordMany(rankData.map(({ id, rank }) => ({
    entityType: 'Application', entityId: id, action: 'Proposed for the interview shortlist', actor: audit.actorFrom(req),
    details: { rank }
  })));
  await approvalNotices.shortlistProposed(vacancyId, req.user);
  res.json(results);
}

module.exports = { create, update, close, addAdvertEvidence, heldRegrets: heldRegretCount, sendHeldRegrets, approve, returnForRevision, reject, resubmit, transitionPostingType, readvertise, listPublic, listForAdmin, progress, getOne, listApplications, saveRanking };
