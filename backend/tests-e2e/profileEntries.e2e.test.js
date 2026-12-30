const request = require('supertest');
const {
  prisma, app, resetDatabase, createStaff, createOrg, createCandidate, staffToken, candidateToken, api, REFEREES,
  expectStatus, attachAcademicDocument, createVacancyFromRequisition
} = require('./helpers');

// The education and certification forms (30 Dec 2026), against a real
// database: the proof on a profile entry (who may open it, and that an
// application waits for it), how O-Level was sat, and the minimum class of
// degree in screening.

let hro;
let hroToken;
let org;

beforeEach(async () => {
  await resetDatabase();
  hro = await createStaff('HR_Officer', 'hro@caa.co.ug');
  hroToken = await staffToken(hro.email);
  org = await createOrg(hro.id);
});

async function openVacancy(body = {}) {
  const vacancy = expectStatus(await createVacancyFromRequisition(hroToken, {
    positionId: org.position.id, postingType: 'External', positionsRequired: 1,
    deadline: new Date(Date.now() + 14 * 86400000).toISOString(), ...body
  }), 201).body;
  await prisma.vacancy.update({ where: { id: vacancy.id }, data: { status: 'Open', approvedAt: new Date() } });
  return vacancy;
}

async function draftFor(token, vacancyId) {
  const draft = expectStatus(await api(token).post('/api/applications', { vacancyId, referees: REFEREES }), 201).body;
  await attachAcademicDocument(token, draft.id);
  return draft;
}

const attachProof = (token, path, id) => request(app).post(`/api/candidates/me/${path}/${id}/proof`)
  .set('Authorization', `Bearer ${token}`)
  .attach('document', Buffer.from('%PDF-1.4 testimonial'), { filename: 'Testimonial.pdf', contentType: 'application/pdf' });

test('a qualification still being studied needs its proof before an application goes in; only its owner and staff open it', async () => {
  const amina = await createCandidate({ fullName: 'Amina Nakato', email: 'amina@example.com' });
  const other = await createCandidate({ fullName: 'Peter Ouma', email: 'peter@example.com' });
  const token = await candidateToken(amina.email);
  const otherToken = await candidateToken(other.email);

  const masters = expectStatus(await api(token).post('/api/candidates/me/education', {
    institution: 'Uganda Management Institute', qualificationLevel: 'Masters', fieldOfStudy: 'Business Administration',
    status: 'Ongoing', yearStarted: 2025, yearCompleted: new Date().getFullYear() + 1
  }), 201).body;
  expect(masters).toMatchObject({ status: 'Ongoing', yearStarted: 2025, classOfDegree: null });

  const vacancy = await openVacancy();
  const draft = await draftFor(token, vacancy.id);
  const refused = expectStatus(await api(token).patch(`/api/applications/${draft.id}/submit`, { consent: true }), 400);
  expect(refused.body).toMatchObject({ code: 'PROOF_REQUIRED', missing: [expect.stringContaining("Master's degree in Business Administration")] });

  // Not on someone else's entry.
  expectStatus(await attachProof(otherToken, 'education', masters.id), 404);
  const proof = expectStatus(await attachProof(token, 'education', masters.id), 200).body;
  expect(proof).toMatchObject({ proofName: 'Testimonial.pdf', proofUrl: expect.stringMatching(/^\/api\/files\/.+\.pdf$/) });

  const filename = proof.proofUrl.split('/').pop();
  expectStatus(await api(token).get(`/api/files/${filename}`), 200);
  expectStatus(await api(otherToken).get(`/api/files/${filename}`), 403);
  expectStatus(await api(hroToken).get(`/api/files/${filename}`), 200);
  const logged = await prisma.dataAccessLog.findFirst({ where: { action: 'Opened a proof document on a profile' } });
  expect(logged).toBeTruthy();

  expectStatus(await api(token).patch(`/api/applications/${draft.id}/submit`, { consent: true }), 200);
});

test('a certification in progress needs its proof too; trainings are their own list', async () => {
  const amina = await createCandidate({ fullName: 'Amina Nakato', email: 'amina@example.com' });
  const token = await candidateToken(amina.email);
  const cert = expectStatus(await api(token).post('/api/candidates/me/certificates', {
    name: 'ACCA', issuingOrganization: 'ACCA', certificationNumber: '1234567', status: 'InProgress'
  }), 201).body;
  expectStatus(await api(token).post('/api/candidates/me/trainings', {
    name: 'Dangerous Goods Regulations', provider: 'IATA', status: 'Completed', yearCompleted: 2024, duration: '5 days'
  }), 201);

  const me = expectStatus(await api(token).get('/api/candidates/me'), 200).body;
  expect(me.certificates[0]).toMatchObject({ certificationNumber: '1234567', status: 'InProgress' });
  expect(me.trainings).toEqual([expect.objectContaining({ name: 'Dangerous Goods Regulations', provider: 'IATA', duration: '5 days' })]);

  const vacancy = await openVacancy();
  const draft = await draftFor(token, vacancy.id);
  expect(expectStatus(await api(token).patch(`/api/applications/${draft.id}/submit`, { consent: true }), 400).body.code).toBe('PROOF_REQUIRED');
  expectStatus(await attachProof(token, 'certificates', cert.id), 200);
  expectStatus(await api(token).patch(`/api/applications/${draft.id}/submit`, { consent: true }), 200);
});

test('saying O-Level was sat another way removes the UNEB grades, and its grades follow that system', async () => {
  const amina = await createCandidate({ fullName: 'Amina Nakato', email: 'amina@example.com' });
  const token = await candidateToken(amina.email);
  expectStatus(await api(token).post('/api/candidates/me/exam-grades', { level: 'OLevel', subject: 'Mathematics', grade: '2' }), 201);
  const changed = expectStatus(await api(token).put('/api/candidates/me/exam-systems', { level: 'OLevel', system: 'KCSE' }), 200).body;
  expect(changed).toEqual({ oLevelSystem: 'KCSE', removedGrades: 1 });
  expectStatus(await api(token).post('/api/candidates/me/exam-grades', { level: 'OLevel', subject: 'Mathematics', grade: '2' }), 400);
  expectStatus(await api(token).post('/api/candidates/me/exam-grades', { level: 'OLevel', subject: 'Mathematics', grade: 'B+' }), 201);
  expect(await prisma.examGrade.count({ where: { candidateId: amina.id } })).toBe(1);
});

test('the minimum class of degree: a lower class is refused, a US class goes to HR', async () => {
  const vacancy = await openVacancy({ minimumDegreeClass: 'SecondUpper' });
  expect((await prisma.vacancy.findUnique({ where: { id: vacancy.id } })).minimumDegreeClass).toBe('SecondUpper');

  const lower = await createCandidate({ fullName: 'Amina Nakato', email: 'amina@example.com' });
  await prisma.education.updateMany({ where: { candidateId: lower.id }, data: { status: 'Completed', classOfDegree: 'SecondLower' } });
  const lowerToken = await candidateToken(lower.email);
  const lowerDraft = await draftFor(lowerToken, vacancy.id);
  const refused = expectStatus(await api(lowerToken).patch(`/api/applications/${lowerDraft.id}/submit`, { consent: true }), 422);
  expect(refused.body.reasons).toContain('Below minimum class of degree (requires Second Class (Upper), has Second Class (Lower))');

  const us = await createCandidate({ fullName: 'John Smith', email: 'john@example.com' });
  await prisma.education.updateMany({ where: { candidateId: us.id }, data: { status: 'Completed', classOfDegree: 'CumLaude' } });
  const usToken = await candidateToken(us.email);
  const usDraft = await draftFor(usToken, vacancy.id);
  // Evidence of the class (the transcript) is an academic document, already attached.
  expectStatus(await api(usToken).patch(`/api/applications/${usDraft.id}/submit`, { consent: true }), 200);
  const results = JSON.parse((await prisma.application.findUnique({ where: { id: usDraft.id } })).essentialCriteriaResults);
  expect(results.find((r) => r.key === 'degreeClass')).toMatchObject({ met: null, detail: 'Cum laude - compare by hand' });
});
