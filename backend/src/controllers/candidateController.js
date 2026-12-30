const prisma = require('../config/db');
const candidateModel = require('../models/candidateModel');
const internalProfileModel = require('../models/internalProfileModel');
const audit = require('../services/auditService');
const applicationModel = require('../models/applicationModel');
const profileEntriesModel = require('../models/profileEntriesModel');
const { validateNationalId, normalizeNationalId } = require('../utils/validators');
const { employmentCheckRequired } = require('../utils/employmentCheck');
const { checkAndFireCompletionEvent } = require('../services/profileCompletionService');
const { fileUrl } = require('../middleware/upload');
const { educationKey, workExperienceKey, certificateKey, examGradeKey, trainingKey } = require('../utils/entryDedup');
const edu = require('../utils/educationOptions');
const { removeUploads } = require('../utils/uploadFiles');
const { splitDuties } = require('../utils/dutyList');
const { toPublicVacancy } = require('../utils/publicVacancy');
const { toCandidateOffer } = require('../services/offerService');
const { toCandidateInterview } = require('../utils/candidateInterview');
const internalEmployment = require('../services/internalEmploymentService');
const rules = require('../utils/profileValidation');
const { RECORD_ORDER } = require('../utils/recordOrder');

// Candidate rows carry passwordHash - fine for the internal auth-check
// reads in candidateAuthController, but every response here goes straight
// to the candidate's own browser as JSON, so it must never ride along.
function omitPasswordHash(candidate) {
  if (!candidate) return candidate;
  const { passwordHash, entraObjectId, ...safe } = candidate;
  // Whether they sign in with Microsoft, without the identifier itself.
  return { ...safe, signsInWithMicrosoft: Boolean(entraObjectId) };
}

async function me(req, res) {
  const candidate = await candidateModel.findById(req.user.id, {
    workExperience: RECORD_ORDER.workExperience, education: RECORD_ORDER.education, examGrades: true, certificates: RECORD_ORDER.certificates,
    trainings: RECORD_ORDER.trainings, internalProfile: true
  });
  // Whether HR's employment check is required here (off on a test server,
  // utils/employmentCheck.js) - the candidate pages word the check by it.
  res.json({ ...omitPasswordHash(candidate), employmentCheckRequired: employmentCheckRequired() });
}

async function addWorkExperience(req, res) {
  const { employer, jobTitle, startDate, endDate, duties } = req.body;
  const datesError = rules.workDatesError({ startDate, endDate });
  if (datesError) return res.status(400).json({ error: datesError, code: 'INVALID_DATES' });

  // Idempotent: re-submitting an entry equivalent to one already on file
  // (a re-uploaded CV suggesting the same role again, a retried or
  // double-clicked request) returns the existing row instead of creating
  // a duplicate - see entryDedup.js for what counts as "equivalent". Not
  // keyed on duties - a later edit that only fills in/refines the duty
  // list for the same role is still the same entry, not a new one.
  const existing = await profileEntriesModel.findWorkExperienceForCandidate(req.user.id);
  const key = workExperienceKey({ employer, jobTitle, startDate });
  const duplicate = existing.find((e) => workExperienceKey(e) === key);
  if (duplicate) return res.status(200).json(duplicate);

  const entry = await profileEntriesModel.createWorkExperience({
    candidateId: req.user.id, employer, jobTitle,
    startDate: new Date(startDate),
    endDate: endDate ? new Date(endDate) : null,
    duties: duties === undefined ? [] : splitDuties(duties)
  });
  await checkAndFireCompletionEvent(req.user.id);
  res.status(201).json(entry);
}

// --- Education, trainings and certifications ---------------------------------
// The choices and rules are in utils/educationOptions.js (mirrored in the
// frontend). O-Level and A-Level are results (addExamGrade below), not levels.

const trim = (v) => (typeof v === 'string' ? v.trim() : '');
const yearOrNull = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
const bad = (res, error, code) => res.status(400).json(code ? { error, code } : { error });

// What a candidate sent for a qualification, checked - { data } or { error, code }.
// The year started is required on a new entry only: entries from before have none.
function readEducation(body, { creating }) {
  const institution = trim(body.institution);
  const fieldOfStudy = trim(body.fieldOfStudy);
  const { qualificationLevel } = body;
  if (!institution) return { error: 'Institution is required' };
  if (!edu.EDUCATION_LEVELS.includes(qualificationLevel)) return { error: `Qualification level must be one of: ${edu.EDUCATION_LEVELS.join(', ')}` };
  if (!fieldOfStudy) return { error: 'Course name is required' };
  const qualificationOther = trim(body.qualificationOther).slice(0, 150) || null;
  const status = body.status || null;
  if (status !== null && !edu.EDUCATION_STATUSES.includes(status)) return { error: `Status must be one of: ${edu.EDUCATION_STATUSES.join(', ')}` };
  if (creating && !status) return { error: 'Say whether the qualification is completed, ongoing or discontinued' };
  if (creating && yearOrNull(body.yearStarted) === null) return { error: 'Year started is required', code: 'INVALID_DATES' };
  const yearsError = rules.studyYearsError({ yearStarted: body.yearStarted, yearCompleted: body.yearCompleted, status });
  if (yearsError) return { error: yearsError, code: 'INVALID_DATES' };
  let classOfDegree = body.classOfDegree || null;
  let classOther = null;
  if (classOfDegree !== null) {
    if (!edu.classesFor(qualificationLevel).includes(classOfDegree)) return { error: 'Choose a class from the list for this qualification' };
    if (classOfDegree === 'Other') {
      classOther = trim(body.classOther).slice(0, 100) || null;
      if (!classOther) return { error: 'Type the class of the qualification' };
    }
  }
  // No class for a qualification still being studied.
  if (status === 'Ongoing') classOfDegree = classOther = null;
  return {
    data: {
      institution, qualificationLevelText: qualificationOther || qualificationLevel, qualificationLevel, qualificationOther, fieldOfStudy,
      yearStarted: yearOrNull(body.yearStarted), yearCompleted: yearOrNull(body.yearCompleted), status, classOfDegree, classOther
    }
  };
}

async function addEducation(req, res) {
  const read = readEducation(req.body, { creating: true });
  if (read.error) return bad(res, read.error, read.code);

  // Idempotent: re-submitting an entry equivalent to one already on file
  // returns the existing row (see addWorkExperience and entryDedup.js).
  const existing = await profileEntriesModel.findEducationForCandidate(req.user.id);
  const key = educationKey(read.data);
  const duplicate = existing.find((e) => educationKey(e) === key);
  if (duplicate) return res.status(200).json(duplicate);

  const entry = await profileEntriesModel.createEducation({ candidateId: req.user.id, ...read.data });
  await checkAndFireCompletionEvent(req.user.id);
  res.status(201).json(entry);
}

async function updateEducation(req, res) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid education id' });
  const read = readEducation(req.body, { creating: false });
  if (read.error) return bad(res, read.error, read.code);
  const result = await profileEntriesModel.updateEducation(id, req.user.id, read.data);
  if (result.count === 0) return res.status(404).json({ error: 'Education entry not found' });
  await checkAndFireCompletionEvent(req.user.id);
  res.json({ message: 'Education entry updated' });
}

async function deleteEducation(req, res) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid education id' });
  const entry = await profileEntriesModel.findEducationEntry(id, req.user.id);
  const result = await profileEntriesModel.deleteEducation(id, req.user.id);
  if (result.count === 0) return res.status(404).json({ error: 'Education entry not found' });
  if (entry?.proofUrl) await removeUploads(entry.proofUrl);
  res.json({ message: 'Education entry deleted' });
}

async function updateWorkExperience(req, res) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid work experience id' });
  const { employer, jobTitle, startDate, endDate, duties } = req.body;
  const datesError = rules.workDatesError({ startDate, endDate });
  if (datesError) return res.status(400).json({ error: datesError, code: 'INVALID_DATES' });
  const result = await profileEntriesModel.updateWorkExperience(id, req.user.id, {
    employer, jobTitle,
    startDate: new Date(startDate),
    endDate: endDate ? new Date(endDate) : null,
    duties: duties === undefined ? [] : splitDuties(duties)
  });
  if (result.count === 0) return res.status(404).json({ error: 'Work experience entry not found' });
  res.json({ message: 'Work experience entry updated' });
}

async function deleteWorkExperience(req, res) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid work experience id' });
  const result = await profileEntriesModel.deleteWorkExperience(id, req.user.id);
  if (result.count === 0) return res.status(404).json({ error: 'Work experience entry not found' });
  res.json({ message: 'Work experience entry deleted' });
}

// A professional certification - optional, never part of profile completeness.
function readCertificate(body) {
  const name = trim(body.name);
  const issuingOrganization = trim(body.issuingOrganization);
  if (!name || !issuingOrganization) return { error: 'Certification and issuing body are required' };
  const status = body.status || null;
  if (status !== null && !edu.CERTIFICATION_STATUSES.includes(status)) return { error: `Status must be one of: ${edu.CERTIFICATION_STATUSES.join(', ')}` };
  const datesError = rules.certificateDatesError({ issueDate: body.issueDate, expiryDate: body.expiryDate });
  if (datesError) return { error: datesError, code: 'INVALID_DATES' };
  return {
    data: {
      name, issuingOrganization, status,
      certificationNumber: trim(body.certificationNumber).slice(0, 100) || null,
      issueDate: body.issueDate ? new Date(body.issueDate) : null,
      expiryDate: body.expiryDate ? new Date(body.expiryDate) : null
    }
  };
}

async function addCertificate(req, res) {
  const read = readCertificate(req.body);
  if (read.error) return bad(res, read.error, read.code);
  // Idempotent - see addWorkExperience. expiryDate is left out of the key so
  // correcting/adding it later doesn't spawn a duplicate row.
  const existing = await profileEntriesModel.findCertificatesForCandidate(req.user.id);
  const key = certificateKey(read.data);
  const duplicate = existing.find((c) => certificateKey(c) === key);
  if (duplicate) return res.status(200).json(duplicate);
  const entry = await profileEntriesModel.createCertificate({ candidateId: req.user.id, ...read.data });
  res.status(201).json(entry);
}

async function updateCertificate(req, res) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid certificate id' });
  const read = readCertificate(req.body);
  if (read.error) return bad(res, read.error, read.code);
  const result = await profileEntriesModel.updateCertificate(id, req.user.id, read.data);
  if (result.count === 0) return res.status(404).json({ error: 'Certificate entry not found' });
  res.json({ message: 'Certificate entry updated' });
}

async function deleteCertificate(req, res) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid certificate id' });
  const entry = await profileEntriesModel.findCertificateEntry(id, req.user.id);
  const result = await profileEntriesModel.deleteCertificate(id, req.user.id);
  if (result.count === 0) return res.status(404).json({ error: 'Certificate entry not found' });
  if (entry?.proofUrl) await removeUploads(entry.proofUrl);
  res.json({ message: 'Certificate entry deleted' });
}

// Another training - optional, like certifications.
function readTraining(body, { creating }) {
  const name = trim(body.name);
  const provider = trim(body.provider);
  if (!name || !provider) return { error: 'Training and provider are required' };
  const status = body.status || null;
  if (status !== null && !edu.TRAINING_STATUSES.includes(status)) return { error: `Status must be one of: ${edu.TRAINING_STATUSES.join(', ')}` };
  if (creating && !status) return { error: 'Say whether the training is completed or ongoing' };
  const yearsError = rules.studyYearsError({ yearStarted: body.yearStarted, yearCompleted: body.yearCompleted, status });
  if (yearsError) return { error: yearsError, code: 'INVALID_DATES' };
  return {
    data: {
      name, provider, status, duration: trim(body.duration).slice(0, 50) || null,
      yearStarted: yearOrNull(body.yearStarted), yearCompleted: yearOrNull(body.yearCompleted)
    }
  };
}

async function addTraining(req, res) {
  const read = readTraining(req.body, { creating: true });
  if (read.error) return bad(res, read.error, read.code);
  const existing = await profileEntriesModel.findTrainingsForCandidate(req.user.id);
  const key = trainingKey(read.data);
  const duplicate = existing.find((t) => trainingKey(t) === key);
  if (duplicate) return res.status(200).json(duplicate);
  const entry = await profileEntriesModel.createTraining({ candidateId: req.user.id, ...read.data });
  res.status(201).json(entry);
}

async function updateTraining(req, res) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid training id' });
  const read = readTraining(req.body, { creating: false });
  if (read.error) return bad(res, read.error, read.code);
  const result = await profileEntriesModel.updateTraining(id, req.user.id, read.data);
  if (result.count === 0) return res.status(404).json({ error: 'Training entry not found' });
  res.json({ message: 'Training entry updated' });
}

async function deleteTraining(req, res) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid training id' });
  const entry = await profileEntriesModel.findTrainingEntry(id, req.user.id);
  const result = await profileEntriesModel.deleteTraining(id, req.user.id);
  if (result.count === 0) return res.status(404).json({ error: 'Training entry not found' });
  if (entry?.proofUrl) await removeUploads(entry.proofUrl);
  res.json({ message: 'Training entry deleted' });
}

// The proof on an entry - a testimonial for a qualification being studied, a
// letter for a certification under way, an attendance certificate - one file
// per entry, a new one replacing it. POST multipart `document`; DELETE removes it.
const PROOF_KINDS = {
  education: { find: 'findEducationEntry', set: 'setEducationProof', noun: 'Education entry' },
  certificate: { find: 'findCertificateEntry', set: 'setCertificateProof', noun: 'Certificate entry' },
  training: { find: 'findTrainingEntry', set: 'setTrainingProof', noun: 'Training entry' }
};

function attachProof(kind) {
  const cfg = PROOF_KINDS[kind];
  return async (req, res) => {
    const id = Number(req.params.id);
    const uploaded = req.file ? fileUrl(req.file) : null;
    if (!Number.isInteger(id)) { await removeUploads(uploaded); return res.status(400).json({ error: 'Invalid entry id' }); }
    if (!uploaded) return res.status(400).json({ error: 'Choose a file to attach', code: 'FILE_REQUIRED' });
    const entry = await profileEntriesModel[cfg.find](id, req.user.id);
    if (!entry) { await removeUploads(uploaded); return res.status(404).json({ error: `${cfg.noun} not found` }); }
    const proofName = String(req.file.originalname || 'Proof').slice(0, 190);
    await profileEntriesModel[cfg.set](id, req.user.id, { proofUrl: uploaded, proofName });
    if (entry.proofUrl && entry.proofUrl !== uploaded) await removeUploads(entry.proofUrl);
    res.json({ proofUrl: uploaded, proofName });
  };
}

function removeProof(kind) {
  const cfg = PROOF_KINDS[kind];
  return async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid entry id' });
    const entry = await profileEntriesModel[cfg.find](id, req.user.id);
    if (!entry) return res.status(404).json({ error: `${cfg.noun} not found` });
    await profileEntriesModel[cfg.set](id, req.user.id, { proofUrl: null, proofName: null });
    if (entry.proofUrl) await removeUploads(entry.proofUrl);
    res.json({ message: 'Proof removed' });
  };
}

// --- O-Level and A-Level --------------------------------------------------------
// The candidate first says how they sat each level (setExamSystem); grades are
// checked against that system's grading.

async function examSystemFor(candidateId, level) {
  const candidate = await candidateModel.findById(candidateId);
  return edu.systemOf(candidate, level);
}

function validateExamGradeInput({ level, subject, grade }, system) {
  if (!edu.SECONDARY_LEVELS.includes(level)) return `Level must be one of: ${edu.SECONDARY_LEVELS.join(', ')}`;
  if (!trim(subject)) return 'Subject is required';
  return edu.examGradeError(level, system, grade);
}

// Optional, same as certifications - never part of profile completeness.
async function addExamGrade(req, res) {
  const { level, subject } = req.body;
  const grade = trim(req.body.grade);
  const validationError = validateExamGradeInput({ level, subject, grade }, edu.SECONDARY_LEVELS.includes(level) ? await examSystemFor(req.user.id, level) : null);
  if (validationError) return res.status(400).json({ error: validationError });

  // Idempotent - see addWorkExperience. grade is excluded from the key (see
  // examGradeKey), so a corrected grade is a job for the "edit" action.
  const existing = await profileEntriesModel.findExamGradesForCandidate(req.user.id);
  const key = examGradeKey({ level, subject });
  const duplicate = existing.find((g) => examGradeKey(g) === key);
  if (duplicate) return res.status(200).json(duplicate);

  const entry = await profileEntriesModel.createExamGrade({ candidateId: req.user.id, level, subject: trim(subject), grade });
  res.status(201).json(entry);
}

async function updateExamGrade(req, res) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid exam grade id' });
  const { level, subject } = req.body;
  const grade = trim(req.body.grade);
  const validationError = validateExamGradeInput({ level, subject, grade }, edu.SECONDARY_LEVELS.includes(level) ? await examSystemFor(req.user.id, level) : null);
  if (validationError) return res.status(400).json({ error: validationError });
  const result = await profileEntriesModel.updateExamGrade(id, req.user.id, { level, subject: trim(subject), grade });
  if (result.count === 0) return res.status(404).json({ error: 'Exam grade entry not found' });
  res.json({ message: 'Exam grade entry updated' });
}

async function deleteExamGrade(req, res) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid exam grade id' });
  const result = await profileEntriesModel.deleteExamGrade(id, req.user.id);
  if (result.count === 0) return res.status(404).json({ error: 'Exam grade entry not found' });
  res.json({ message: 'Exam grade entry deleted' });
}

// PUT /api/candidates/me/exam-systems { level, system } - how they sat O-Level
// or A-Level. The grades on file for that level were given for the previous
// system, so a change removes them (the page asks first); so does "did not sit".
async function setExamSystem(req, res) {
  const { level, system } = req.body;
  if (!edu.SECONDARY_LEVELS.includes(level)) return res.status(400).json({ error: `Level must be one of: ${edu.SECONDARY_LEVELS.join(', ')}` });
  if (!edu.EXAM_SYSTEMS[level][system]) return res.status(400).json({ error: `System must be one of: ${Object.keys(edu.EXAM_SYSTEMS[level]).join(', ')}` });
  const current = await examSystemFor(req.user.id, level);
  const field = level === 'OLevel' ? 'oLevelSystem' : 'aLevelSystem';
  if (current === system) return res.json({ [field]: system, removedGrades: 0 });
  const [removed] = await prisma.$transaction([
    prisma.examGrade.deleteMany({ where: { candidateId: req.user.id, level } }),
    prisma.candidate.update({ where: { id: req.user.id }, data: { [field]: system } })
  ]);
  res.json({ [field]: system, removedGrades: removed.count });
}


// Candidate-level profile fields (location, NIN, district of origin,
// LinkedIn/portfolio links) - persist across every application this
// candidate ever submits, same principle as education/workExperience.
// nationalId already existed on Candidate (set at registration); this is
// the first endpoint that lets a candidate edit it afterward.

async function updateProfile(req, res) {
  const { location, districtOfOrigin, linkedinUrl, portfolioUrl, dateOfBirth, flyingHours } = req.body;
  // The NIN is the only identity document an External candidate gives (no
  // passports). Internal candidates give none: HR knows them by their
  // employee number (internal profile), so a NIN from them is ignored.
  const nationalId = req.body.nationalId === undefined || req.user.candidateType === 'Internal'
    ? undefined : normalizeNationalId(req.body.nationalId);
  // Deliberately doesn't describe the NIN format - just flags the entry as
  // wrong and asks for a correct one, matching the frontend's own message
  // (ProfileCompletionForm.jsx / validators.js).
  if (nationalId && !validateNationalId(nationalId)) {
    return res.status(400).json({ error: 'That doesn\'t look like a valid National Identification Number (NIN). Please check and enter it again.' });
  }

  const data = {};
  if (nationalId !== undefined) data.nationalId = nationalId || null;
  if (location !== undefined) data.location = location || null;
  if (districtOfOrigin !== undefined) {
    const district = typeof districtOfOrigin === 'string' ? districtOfOrigin.trim() : '';
    if (district.length > 100) return res.status(400).json({ error: 'District of origin is too long' });
    data.districtOfOrigin = district || null;
  }
  // Links are stored as full web addresses (https:// added when left out).
  for (const [field, value, label] of [['linkedinUrl', linkedinUrl, 'LinkedIn'], ['portfolioUrl', portfolioUrl, 'Portfolio']]) {
    if (value === undefined) continue;
    const link = rules.normalizeUrl(value, label);
    if (link.error) return res.status(400).json({ error: link.error, code: 'INVALID_LINK' });
    data[field] = link.value || null;
  }
  if (dateOfBirth !== undefined) {
    const dobError = rules.dateOfBirthError(dateOfBirth);
    if (dobError) return res.status(400).json({ error: dobError, code: 'INVALID_DATES' });
    data.dateOfBirth = dateOfBirth ? new Date(rules.dayOf(dateOfBirth)) : null;
  }
  if (flyingHours !== undefined) data.flyingHours = flyingHours !== '' && flyingHours != null ? Number(flyingHours) : null;

  let candidate;
  try {
    candidate = await candidateModel.update(req.user.id, data);
  } catch (err) {
    // nationalId is @unique (see schema.prisma) - two accounts claiming
    // the same NIN surfaces here as a Prisma
    // P2002 rather than something worth exposing raw to the candidate.
    if (err.code === 'P2002' && err.meta?.target?.includes('nationalId')) {
      return res.status(409).json({ error: 'This NIN is already registered on another account.' });
    }
    throw err;
  }
  await checkAndFireCompletionEvent(req.user.id);
  res.json(omitPasswordHash(candidate));
}

// Optional - never part of profileCompleteness's required fields. Old
// photo files, if any, are deliberately left on disk rather than
// unlinked, matching the rest of this codebase's uploads (a replaced
// cvUrl/coverLetterUrl isn't cleaned up either).
async function updatePhoto(req, res) {
  if (!req.file) return res.status(400).json({ error: 'No photo uploaded' });
  const candidate = await candidateModel.update(req.user.id, { photoUrl: fileUrl(req.file) });
  res.json(omitPasswordHash(candidate));
}

async function removePhoto(req, res) {
  const candidate = await candidateModel.update(req.user.id, { photoUrl: null });
  res.json(omitPasswordHash(candidate));
}

const dayOf = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const textOf = (v) => String(v ?? '').trim().toLowerCase();
function internalDetailsChanged(current, next) {
  return ['employeeId', 'department', 'position'].some((k) => next[k] !== undefined && textOf(current[k]) !== textOf(next[k]))
    || dayOf(current.dateJoined) !== dayOf(next.dateJoined);
}

async function updateInternalProfile(req, res) {
  if (req.user.candidateType !== 'Internal') {
    return res.status(403).json({ error: 'Only internal candidates have an internal profile' });
  }
  const { dateJoined } = req.body;
  if (dateJoined) {
    const born = (await candidateModel.findById(req.user.id))?.dateOfBirth;
    const joinedError = rules.dateJoinedError(dateJoined, born);
    if (joinedError) return res.status(400).json({ error: joinedError, code: 'INVALID_DATES' });
  }
  // The employee number is how HR identifies an internal candidate (they give
  // no National ID), so it is required.
  const employeeId = String(req.body.employeeId ?? '').trim();
  if (!employeeId) return res.status(400).json({ error: 'Enter your UCAA employee number', code: 'EMPLOYEE_NUMBER_REQUIRED' });
  // Department and position are picked from the organisation structure, by
  // id; the names stored beside them come from those rows, never the request.
  const employment = await internalEmployment.pickedEmployment(req.body);
  const data = {
    employeeId: employeeId.slice(0, 64), ...employment,
    dateJoined: dateJoined ? new Date(dateJoined) : null
  };
  // HR verified the details as they were. Changing any of them sends the
  // profile back to Pending, so HR checks the new details before the
  // candidate applies again (utils/employmentCheck.js) or is shortlisted
  // (workflowService.assertCanShortlist) - the earlier evidence stays on file.
  // detailsUpdatedAt is how long they have waited for that check.
  const current = await internalProfileModel.findByCandidateId(req.user.id);
  const changed = Boolean(current) && internalDetailsChanged(current, data);
  // First given (or first picked from the lists) starts the wait too.
  if (!current || changed || (!current.departmentId && data.departmentId)) data.detailsUpdatedAt = new Date();
  const backToHr = changed && current.verificationStatus !== 'Pending';
  if (backToHr) {
    Object.assign(data, { verificationStatus: 'Pending', verifiedById: null, verifiedDate: null });
  }
  const profile = await internalProfileModel.updateByCandidateId(req.user.id, data);
  if (backToHr) {
    await audit.record({
      entityType: 'InternalProfile', entityId: req.user.id, actor: audit.actorFrom(req),
      action: 'Employment details changed - back to HR for checking',
      before: current, after: profile, fields: ['department', 'position', 'employeeId', 'dateJoined', 'verificationStatus']
    });
  }
  await checkAndFireCompletionEvent(req.user.id);
  res.json(profile);
}

// GET /api/candidates/me/organisation - the departments and positions an
// internal candidate picks their own from (Internal Careers' employment form).
async function organisationChoices(req, res) {
  if (req.user.candidateType !== 'Internal') {
    return res.status(403).json({ error: 'Only internal candidates have an internal profile' });
  }
  res.json(await internalEmployment.choices());
}

// The application's status as its candidate may know it. Two things are
// HR's until they are final:
//   - the interview shortlist: a candidate is told they are shortlisted only
//     once EXCO has approved it (excoShortlistController), so a shortlist
//     that is only proposed, or approved by HR and still with EXCO, reads as
//     under review - EXCO may yet strike them off. (An application with an
//     interview round from before the EXCO step is past that point.)
//   - an offer not yet issued (see below).
function candidateStatus(application, candidateOffer) {
  // Rejected, but not told yet (heldRegretService): where it stood before -
  // an interview cancelled by the rejection reads as shortlisted.
  if (application.status === 'Rejected' && application.regretHeldAt) {
    const before = application.statusBeforeRejection === 'InterviewScheduled' ? 'Shortlisted' : application.statusBeforeRejection || 'UnderReview';
    return candidateStatus({ ...application, status: before, regretHeldAt: null }, candidateOffer);
  }
  const { status } = application;
  if (status === 'Offered' && !candidateOffer) return 'Interviewed';
  if (status === 'ShortlistProposed') return 'UnderReview';
  if (status === 'Shortlisted' && !application.excoApprovalId && !(application.interviewRounds || []).length) return 'UnderReview';
  return status;
}

// Each application embeds its full Vacancy row (include: { vacancy: true }),
// which carries HR-only columns - strip them before they reach the candidate.
// The cut-off stages (15 Dec 2026) each application was invited to, in
// order, as the candidate may see them: the name, date, venue and HR's
// instructions, and where it stands - invited (still ahead), held (results
// being recorded or with EXCO) or done (EXCO has decided). Never the mark,
// fit / unfit or the outcome: a candidate who did not go on hears only with
// the other thank-yous, once the job is closed.
async function candidateStages(applications) {
  const byApp = new Map();
  const ids = applications.filter((a) => a.status !== 'Draft').map((a) => a.id);
  if (!ids.length) return byApp;
  const rows = (await prisma.selectionStageResult.findMany({
    where: { applicationId: { in: ids }, stage: { status: { not: 'Setup' } } },
    select: { applicationId: true, stage: { select: { id: true, name: true, position: true, status: true, scheduledAt: true, venue: true, instructions: true } } }
  })) || [];
  const now = new Date();
  for (const { applicationId, stage } of rows.sort((x, y) => x.stage.position - y.stage.position)) {
    const state = stage.status === 'Decided' ? 'done'
      : stage.status === 'Recording' && stage.scheduledAt && new Date(stage.scheduledAt) > now ? 'invited' : 'held';
    if (!byApp.has(applicationId)) byApp.set(applicationId, []);
    byApp.get(applicationId).push({ id: stage.id, name: stage.name, scheduledAt: stage.scheduledAt, venue: stage.venue, instructions: stage.instructions, state });
  }
  return byApp;
}

async function myApplications(req, res) {
  const applications = await applicationModel.findByCandidate(req.user.id);
  // Seeing an issued offer here is the candidate viewing it (FR-ATS-065).
  const unseen = applications.filter((a) => a.offer?.approvedDate && !a.offer.viewedAt).map((a) => a.offer.id);
  if (unseen.length) {
    await prisma.offer.updateMany({ where: { id: { in: unseen }, viewedAt: null }, data: { viewedAt: new Date() } })
      .catch((err) => console.error('Recording that offers were viewed failed:', err));
  }
  // Interview rounds go through the same kind of whitelist as the vacancy -
  // the panel's scores, recommendation and HR's internal notes stay staff-only.
  // The offer too: nothing until it is issued, and only its terms then
  // (offerService.toCandidateOffer). Until then an Offered application
  // still reads as Interviewed, so the candidate never learns of an offer
  // that is only recommended - or that is then returned or withdrawn.
  // Where they sit on the interview order, the shortlisting committee's
  // ranking, the merit list (Primary or Reserve) and the score HR's ranking
  // starts from is HR's working information, not the candidate's.
  const stagesByApp = await candidateStages(applications);
  res.json(applications.map((a) => {
    const {
      rank, listStatus, meritRank, meritListStatus, meritStatus,
      meritProposedAt, meritProposedById, meritApprovedAt, meritApprovedById,
      committeeRank, committeeBand, committeeScore, committeeAgreement,
      excoApprovalId, shortlistProposedAt, shortlistProposedById, shortlistApprovedAt, shortlistApprovedById,
      statusBeforeRejection, shortlistScore, shortlistScoreReasons, regretHeldAt, ...rest
    } = a;
    const offer = toCandidateOffer(a.offer);
    // A rejection not told yet stays out of sight, reason and date too.
    const untold = a.status === 'Rejected' && regretHeldAt
      ? { rejectedAt: null, rejectedById: null, rejectionReason: null } : {};
    return {
      ...rest,
      ...untold,
      status: candidateStatus(a, offer),
      offer,
      vacancy: toPublicVacancy(a.vacancy),
      selectionStages: stagesByApp.get(a.id) || [],
      interviewRounds: (a.interviewRounds || [])
        .slice().sort((x, y) => x.roundNumber - y.roundNumber)
        .map(toCandidateInterview)
    };
  }));
}

module.exports = {
  me, addWorkExperience, addEducation, updateProfile, updateInternalProfile, myApplications,
  updateEducation, deleteEducation, updateWorkExperience, deleteWorkExperience,
  addCertificate, updateCertificate, deleteCertificate,
  addExamGrade, updateExamGrade, deleteExamGrade, setExamSystem,
  addTraining, updateTraining, deleteTraining, attachProof, removeProof,
  updatePhoto, removePhoto, organisationChoices
};
