jest.mock('../src/config/db', () => require('./__mocks__/db'));
jest.mock('../src/services/profileCompletionService', () => ({ checkAndFireCompletionEvent: jest.fn() }));
jest.mock('../src/utils/uploadFiles', () => ({ removeUploads: jest.fn(), uploadPath: jest.fn() }));
const prisma = require('../src/config/db');
const { removeUploads } = require('../src/utils/uploadFiles');
const candidateController = require('../src/controllers/candidateController');
const edu = require('../src/utils/educationOptions');
const rules = require('../src/utils/profileValidation');

// The director's remarks on the education and certification forms (30 Dec
// 2026): course name, year started, status and proof of study, class of
// degree in place of the CGPA, "Other" qualifications; certification number,
// status and proof; other trainings; how O-Level and A-Level were sat.
// "Today" is 30 December 2026 in Kampala.

function mockRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}
const asCandidate = (body, params = {}, extra = {}) => ({ body, params, user: { id: 7, type: 'candidate', candidateType: 'External' }, ...extra });
const degree = (extra = {}) => ({
  institution: 'Makerere University', qualificationLevel: 'Bachelors', fieldOfStudy: 'Law',
  yearStarted: 2015, yearCompleted: 2019, status: 'Completed', classOfDegree: 'SecondUpper', ...extra
});

beforeAll(() => jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] }).setSystemTime(new Date('2026-12-30T09:00:00Z')));
afterAll(() => jest.useRealTimers());
beforeEach(() => {
  jest.clearAllMocks();
  prisma.education.findMany.mockResolvedValue([]);
  prisma.certificate.findMany.mockResolvedValue([]);
  prisma.training.findMany.mockResolvedValue([]);
  prisma.examGrade.findMany.mockResolvedValue([]);
});

describe('the rules', () => {
  test('a CGPA becomes its class by the Ugandan 5-point bands', () => {
    expect([4.4, 4.39, 3.6, 3.59, 2.8, 2.79, 2.0, 1.99, null].map(edu.classFromCgpa))
      .toEqual(['FirstClass', 'SecondUpper', 'SecondUpper', 'SecondLower', 'SecondLower', 'Pass', 'Pass', null, null]);
  });

  test('the classes offered depend on the level', () => {
    expect(edu.classesFor('Bachelors')).toEqual(expect.arrayContaining(['FirstClass', 'SecondUpper', 'CumLaude', 'NotClassified', 'Other']));
    expect(edu.classesFor('Masters')).toEqual(['Distinction', 'Merit', 'Pass', 'NotClassified', 'Other']);
    expect(edu.classesFor('Diploma')).toContain('Credit');
    expect(edu.classesFor('PhD')).toEqual([]);
  });

  test('years: no start in the future, an expected completion up to ten years ahead, never before the start', () => {
    expect(rules.studyYearsError({ yearStarted: 2027 })).toMatch(/can't be in the future/);
    expect(rules.studyYearsError({ yearStarted: 2024, yearCompleted: 2027, status: 'Completed' })).toMatch(/choose Ongoing/);
    expect(rules.studyYearsError({ yearStarted: 2024, yearCompleted: 2027, status: 'Ongoing' })).toBeNull();
    expect(rules.studyYearsError({ yearCompleted: 2037, status: 'Ongoing' })).toMatch(/within the next ten years/);
    expect(rules.studyYearsError({ yearStarted: 2019, yearCompleted: 2015, status: 'Completed' })).toBe("Year completed can't be before the year started.");
    expect(rules.studyYearsError({ yearStarted: 1949 })).toMatch(/from 1950/);
    expect(rules.studyYearsError({})).toBeNull();
  });

  test('grades are checked against how the examination was sat', () => {
    expect(edu.examGradeError('OLevel', 'UNEB', '3')).toBeNull();
    expect(edu.examGradeError('OLevel', 'UNEB', 'B')).toMatch(/one of: 1, 2/);
    expect(edu.examGradeError('OLevel', 'UNEBNew', 'B')).toBeNull();
    expect(edu.examGradeError('OLevel', 'KCSE', 'B+')).toBeNull();
    expect(edu.examGradeError('ALevel', 'Cambridge', 'A*')).toBeNull();
    expect(edu.examGradeError('ALevel', 'KCSE', 'A')).toBe('Choose how you sat the examination');
    expect(edu.examGradeError('OLevel', 'Other', 'Merit')).toBeNull();
    expect(edu.examGradeError('OLevel', 'Other', 'x'.repeat(11))).toMatch(/10 characters/);
    expect(edu.examGradeError('OLevel', 'NotSat', '1')).toMatch(/did not sit O-Level/);
  });

  test('what still needs its proof: a qualification being studied, a certification in progress', () => {
    expect(edu.missingProof({
      education: [
        { qualificationLevel: 'Masters', fieldOfStudy: 'Business Administration', status: 'Ongoing' },
        { qualificationLevel: 'Masters', fieldOfStudy: 'Law', status: 'Ongoing', proofUrl: '/api/files/a.pdf' },
        { qualificationLevel: 'Bachelors', fieldOfStudy: 'Law', status: 'Completed' }
      ],
      certificates: [{ name: 'ACCA', status: 'InProgress' }, { name: 'CIPS', status: 'Active' }]
    })).toEqual([
      "Master's degree in Business Administration (still studying) - a testimonial or admission letter",
      'ACCA (in progress) - proof that it is under way'
    ]);
    expect(edu.missingProof({ education: [{ qualificationLevel: 'Bachelors', qualificationOther: 'Bachelor of Laws (LLB)', fieldOfStudy: 'Law', status: 'Ongoing' }] }))
      .toEqual(['Bachelor of Laws (LLB) in Law (still studying) - a testimonial or admission letter']);
  });
});

describe('education', () => {
  test('a new qualification needs its status and year started', async () => {
    let res = mockRes();
    await candidateController.addEducation(asCandidate(degree({ status: '' })), res);
    expect(res.json).toHaveBeenCalledWith({ error: 'Say whether the qualification is completed, ongoing or discontinued' });
    res = mockRes();
    await candidateController.addEducation(asCandidate(degree({ yearStarted: '' })), res);
    expect(res.json).toHaveBeenCalledWith({ error: 'Year started is required', code: 'INVALID_DATES' });
    expect(prisma.education.create).not.toHaveBeenCalled();
  });

  test('saves the course, years, status, class and an "Other" qualification', async () => {
    prisma.education.create.mockResolvedValue({ id: 3 });
    const res = mockRes();
    await candidateController.addEducation(asCandidate(degree({ qualificationOther: ' Bachelor of Laws (LLB) ' })), res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(prisma.education.create).toHaveBeenCalledWith({
      data: {
        candidateId: 7, institution: 'Makerere University', qualificationLevel: 'Bachelors', qualificationLevelText: 'Bachelor of Laws (LLB)',
        qualificationOther: 'Bachelor of Laws (LLB)', fieldOfStudy: 'Law', yearStarted: 2015, yearCompleted: 2019,
        status: 'Completed', classOfDegree: 'SecondUpper', classOther: null
      }
    });
  });

  test('refuses a class the level does not have, and asks what "Other" is', async () => {
    let res = mockRes();
    await candidateController.addEducation(asCandidate(degree({ qualificationLevel: 'Masters', classOfDegree: 'FirstClass' })), res);
    expect(res.json).toHaveBeenCalledWith({ error: 'Choose a class from the list for this qualification' });
    res = mockRes();
    await candidateController.addEducation(asCandidate(degree({ classOfDegree: 'Other' })), res);
    expect(res.json).toHaveBeenCalledWith({ error: 'Type the class of the qualification' });
  });

  test('a qualification still being studied may finish in a later year, and has no class yet', async () => {
    prisma.education.create.mockResolvedValue({ id: 4 });
    const res = mockRes();
    await candidateController.addEducation(asCandidate(degree({ qualificationLevel: 'Masters', status: 'Ongoing', yearStarted: 2025, yearCompleted: 2027, classOfDegree: 'Merit' })), res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(prisma.education.create.mock.calls[0][0].data).toMatchObject({ status: 'Ongoing', yearCompleted: 2027, classOfDegree: null });
  });

  test('an entry from before (no year started, no status) can still be edited', async () => {
    prisma.education.updateMany.mockResolvedValue({ count: 1 });
    const res = mockRes();
    await candidateController.updateEducation(asCandidate(degree({ yearStarted: '', status: '' }), { id: '3' }), res);
    expect(res.json).toHaveBeenCalledWith({ message: 'Education entry updated' });
    expect(prisma.education.updateMany.mock.calls[0][0].data).toMatchObject({ yearStarted: null, status: null });
  });

  test('deleting an entry removes its proof file', async () => {
    prisma.education.findFirst.mockResolvedValue({ id: 3, proofUrl: '/api/files/p.pdf' });
    prisma.education.deleteMany.mockResolvedValue({ count: 1 });
    await candidateController.deleteEducation(asCandidate({}, { id: '3' }), mockRes());
    expect(removeUploads).toHaveBeenCalledWith('/api/files/p.pdf');
  });
});

describe('certifications and trainings', () => {
  test('a certification keeps its number and status', async () => {
    prisma.certificate.create.mockResolvedValue({ id: 5 });
    const res = mockRes();
    await candidateController.addCertificate(asCandidate({ name: 'ACCA', issuingOrganization: 'ACCA', certificationNumber: ' 1234567 ', status: 'InProgress' }), res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(prisma.certificate.create.mock.calls[0][0].data).toMatchObject({ certificationNumber: '1234567', status: 'InProgress', issueDate: null });
  });

  test('a certification with a status that is not one is refused', async () => {
    const res = mockRes();
    await candidateController.addCertificate(asCandidate({ name: 'ACCA', issuingOrganization: 'ACCA', status: 'Pending' }), res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  test('a training is saved once, and needs its status', async () => {
    prisma.training.create.mockResolvedValue({ id: 9 });
    let res = mockRes();
    await candidateController.addTraining(asCandidate({ name: 'Dangerous Goods', provider: 'IATA' }), res);
    expect(res.json).toHaveBeenCalledWith({ error: 'Say whether the training is completed or ongoing' });
    res = mockRes();
    await candidateController.addTraining(asCandidate({ name: 'Dangerous Goods', provider: 'IATA', status: 'Completed', yearCompleted: 2024, duration: '5 days' }), res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(prisma.training.create).toHaveBeenCalledWith({ data: { candidateId: 7, name: 'Dangerous Goods', provider: 'IATA', status: 'Completed', duration: '5 days', yearStarted: null, yearCompleted: 2024 } });

    prisma.training.findMany.mockResolvedValue([{ id: 9, name: 'dangerous goods', provider: 'IATA ' }]);
    res = mockRes();
    await candidateController.addTraining(asCandidate({ name: 'Dangerous Goods', provider: 'IATA', status: 'Completed' }), res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(prisma.training.create).toHaveBeenCalledTimes(1);
  });
});

describe('proof on an entry', () => {
  const file = { filename: 'new.pdf', originalname: 'Testimonial.pdf' };

  test('attaches it, replacing the old one', async () => {
    prisma.education.findFirst.mockResolvedValue({ id: 3, proofUrl: '/api/files/old.pdf' });
    prisma.education.updateMany.mockResolvedValue({ count: 1 });
    const res = mockRes();
    await candidateController.attachProof('education')(asCandidate({}, { id: '3' }, { file }), res);
    expect(prisma.education.updateMany).toHaveBeenCalledWith({ where: { id: 3, candidateId: 7 }, data: { proofUrl: '/api/files/new.pdf', proofName: 'Testimonial.pdf' } });
    expect(removeUploads).toHaveBeenCalledWith('/api/files/old.pdf');
    expect(res.json).toHaveBeenCalledWith({ proofUrl: '/api/files/new.pdf', proofName: 'Testimonial.pdf' });
  });

  test("on someone else's entry: 404, and the uploaded file is removed", async () => {
    prisma.certificate.findFirst.mockResolvedValue(null);
    const res = mockRes();
    await candidateController.attachProof('certificate')(asCandidate({}, { id: '8' }, { file }), res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(removeUploads).toHaveBeenCalledWith('/api/files/new.pdf');
    expect(prisma.certificate.updateMany).not.toHaveBeenCalled();
  });

  test('removing it clears the entry and deletes the file', async () => {
    prisma.training.findFirst.mockResolvedValue({ id: 9, proofUrl: '/api/files/t.pdf' });
    prisma.training.updateMany.mockResolvedValue({ count: 1 });
    await candidateController.removeProof('training')(asCandidate({}, { id: '9' }), mockRes());
    expect(prisma.training.updateMany).toHaveBeenCalledWith({ where: { id: 9, candidateId: 7 }, data: { proofUrl: null, proofName: null } });
    expect(removeUploads).toHaveBeenCalledWith('/api/files/t.pdf');
  });
});

describe('O-Level and A-Level', () => {
  test('a grade is checked against the system the candidate sat', async () => {
    prisma.candidate.findUnique.mockResolvedValue({ id: 7, oLevelSystem: 'KCSE' });
    prisma.examGrade.create.mockResolvedValue({ id: 1 });
    let res = mockRes();
    await candidateController.addExamGrade(asCandidate({ level: 'OLevel', subject: 'Mathematics', grade: '3' }), res);
    expect(res.status).toHaveBeenCalledWith(400);
    res = mockRes();
    await candidateController.addExamGrade(asCandidate({ level: 'OLevel', subject: 'Mathematics', grade: 'B+' }), res);
    expect(res.status).toHaveBeenCalledWith(201);
  });

  test('changing how a level was sat removes the grades given for the other system', async () => {
    prisma.candidate.findUnique.mockResolvedValue({ id: 7, oLevelSystem: null });
    prisma.examGrade.deleteMany.mockResolvedValue({ count: 8 });
    prisma.candidate.update.mockResolvedValue({ id: 7 });
    const res = mockRes();
    await candidateController.setExamSystem(asCandidate({ level: 'OLevel', system: 'NotSat' }), res);
    expect(prisma.examGrade.deleteMany).toHaveBeenCalledWith({ where: { candidateId: 7, level: 'OLevel' } });
    expect(prisma.candidate.update).toHaveBeenCalledWith({ where: { id: 7 }, data: { oLevelSystem: 'NotSat' } });
    expect(res.json).toHaveBeenCalledWith({ oLevelSystem: 'NotSat', removedGrades: 8 });
  });

  test('the same system again changes nothing; one a level does not have is refused', async () => {
    prisma.candidate.findUnique.mockResolvedValue({ id: 7, aLevelSystem: 'Cambridge' });
    let res = mockRes();
    await candidateController.setExamSystem(asCandidate({ level: 'ALevel', system: 'Cambridge' }), res);
    expect(prisma.examGrade.deleteMany).not.toHaveBeenCalled();
    res = mockRes();
    await candidateController.setExamSystem(asCandidate({ level: 'ALevel', system: 'KCSE' }), res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
});
