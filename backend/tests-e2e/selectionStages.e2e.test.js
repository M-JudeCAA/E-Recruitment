const request = require('supertest');
const app = require('../src/app');
const {
  prisma, resetDatabase, createStaff, createOrg, staffToken, api, expectStatus, createVacancyFromRequisition
} = require('./helpers');
const { buildScannedPdf } = require('../scripts/lib/requisitionDocument');
const verification = require('../src/services/committeeVerificationService');

// Cut-off stages (15 Dec 2026), against the real database: between EXCO's
// approval of the interview shortlist and the interviews, a written test
// recorded by HR off the signed sheet (pass mark) and a medical recorded by
// assessors on their links (fit / unfit). Each closes, its report goes to
// EXCO, and EXCO's decision drops those who failed or were struck off; the
// interviews wait for every stage.

let staff;
let tokens;
let vacancy;
let apps;
const NAMES = ['Ann Able', 'Ben Bright', 'Cat Clear', 'Dan Dim'];

beforeEach(async () => {
  await resetDatabase();
  process.env.INTERNAL_EMAIL_DOMAIN = 'caa.co.ug';
  staff = {
    hro: await createStaff('HR_Officer', 'hro@caa.co.ug'),
    shro: await createStaff('Senior_HR_Officer', 'shro@caa.co.ug'),
    dhra: await createStaff('Director', 'dhra@caa.co.ug')
  };
  tokens = {};
  for (const [key, s] of Object.entries(staff)) tokens[key] = await staffToken(s.email);
  const org = await createOrg(staff.hro.id);
  vacancy = expectStatus(await createVacancyFromRequisition(tokens.hro, {
    positionId: org.position.id, postingType: 'External', positionsRequired: 1,
    deadline: new Date(Date.now() + 14 * 86400000).toISOString()
  }), 201).body;
  await prisma.vacancy.update({ where: { id: vacancy.id }, data: { status: 'Open', deadline: new Date(Date.now() - 86400000) } });
  apps = [];
  for (const name of NAMES) {
    apps.push(await prisma.application.create({
      data: {
        candidate: { create: { fullName: name, email: `${name.split(' ')[0].toLowerCase()}@example.com`, candidateType: 'External' } },
        vacancy: { connect: { id: vacancy.id } }, status: 'Shortlisted', submittedDate: new Date()
      }
    }));
  }
});

afterAll(async () => {
  await prisma.$disconnect();
});

const sheet = () => buildScannedPdf(1);
const record = (stageId, applicationId, fields) => {
  let req = request(app).put(`/api/selection-stages/${stageId}/results/${applicationId}`).set('Authorization', `Bearer ${tokens.hro}`);
  for (const [k, v] of Object.entries(fields)) req = req.field(k, String(v));
  return fields.absent ? req : req.attach('sheet', sheet(), { filename: 'Signed sheet.pdf', contentType: 'application/pdf' });
};
const decide = (stageId, fields) => {
  let req = request(app).post(`/api/selection-stages/${stageId}/exco-decision`).set('Authorization', `Bearer ${tokens.hro}`);
  for (const [k, v] of Object.entries(fields)) req = req.field(k, typeof v === 'string' ? v : JSON.stringify(v));
  return req.attach('report', sheet(), { filename: 'Final report.pdf', contentType: 'application/pdf' })
    .attach('minute', sheet(), { filename: 'EXCO minute.pdf', contentType: 'application/pdf' });
};
const assessorSession = (assessor) => {
  const cookie = `${verification.COOKIE}=${verification.sessionValue(assessor, new Date(), 'stage')}`;
  const url = (path = '') => `/api/stage-panel/${assessor.token}${path}`;
  return {
    get: () => request(app).get(url()).set('Cookie', cookie),
    post: (path, body = {}) => request(app).post(url(path)).set('Cookie', cookie).send(body),
    put: (path, body) => request(app).put(url(path)).set('Cookie', cookie).send(body)
  };
};

test('a written test and a medical, each with its cut-off and EXCO decision, then the interviews', async () => {
  const base = `/api/selection-stages/vacancies/${vacancy.id}`;
  // HR sets up both stages.
  expect(expectStatus(await api(tokens.shro).post(base, { name: 'Written test', kind: 'Scored', recordedBy: 'HR', rule: 'PassMark', passMark: 0 }), 400).body.error).toMatch(/pass mark/);
  expectStatus(await api(tokens.shro).post(base, { name: 'Written test', kind: 'Scored', recordedBy: 'HR', rule: 'PassMark', passMark: 60 }), 200);
  let list = expectStatus(await api(tokens.shro).post(base, { name: 'Medical', kind: 'FitUnfit', recordedBy: 'Panel' }), 200).body;
  const [written, medical] = list.stages;
  expect(medical.position).toBe(2);

  // Nobody is invited before EXCO approves the interview shortlist.
  expect(expectStatus(await api(tokens.shro).post(`/api/selection-stages/${written.id}/invite`, { scheduledAt: '2027-01-10T09:00', venue: 'Training room' }), 409).body.code)
    .toBe('EXCO_SHORTLIST_DECISION_REQUIRED');
  const approval = await prisma.excoShortlistApproval.create({
    data: { vacancyId: vacancy.id, documentUrl: '/api/files/exco.pdf', documentName: 'EXCO.pdf', documentHash: 'x'.repeat(64), uploadedById: staff.hro.id }
  });
  await prisma.application.updateMany({ where: { vacancyId: vacancy.id }, data: { excoApprovalId: approval.id } });
  // The medical waits for the written test.
  await prisma.selectionStageAssessor.create({ data: { stageId: medical.id, name: 'Dr Early', email: 'early@example.com', token: 'early-token' } });
  expect(expectStatus(await api(tokens.shro).post(`/api/selection-stages/${medical.id}/invite`, { scheduledAt: '2027-01-12T09:00', venue: 'Clinic' }), 409).body.code)
    .toBe('PREVIOUS_STAGE_NOT_DECIDED');
  await prisma.selectionStageAssessor.deleteMany({});

  // The interviews wait for the stages.
  const panelBase = `/api/interview-panels/vacancies/${vacancy.id}`;
  expectStatus(await api(tokens.shro).post(panelBase, {}), 200);

  // Written test: invited with date and venue.
  list = expectStatus(await api(tokens.shro).post(`/api/selection-stages/${written.id}/invite`, { scheduledAt: '2027-01-10T09:00', venue: 'Training room', instructions: 'Bring a pen.' }), 200).body;
  expect(list.stages[0].status).toBe('Recording');
  expect(list.stages[0].results).toHaveLength(4);
  const invites = await prisma.candidateNotification.findMany({ where: { type: 'StageInvitation', channel: 'InApp' } });
  expect(invites).toHaveLength(4);
  expect(invites[0].message).toMatch(/Written test .*Training room\. Bring a pen\./);

  // HR records from the signed sheet: a sheet is needed the first time; Dan is absent.
  expect(expectStatus(await request(app).put(`/api/selection-stages/${written.id}/results/${apps[0].id}`).set('Authorization', `Bearer ${tokens.hro}`).field('mark', '80'), 400).body.code)
    .toBe('SHEET_REQUIRED');
  expectStatus(await record(written.id, apps[0].id, { mark: 80 }), 200);
  expectStatus(await record(written.id, apps[1].id, { mark: 65 }), 200);
  expect(expectStatus(await api(tokens.shro).post(`/api/selection-stages/${written.id}/close`, {}), 422).body.missing).toEqual(['Cat Clear', 'Dan Dim']);
  expectStatus(await record(written.id, apps[2].id, { mark: 55 }), 200);
  expectStatus(await record(written.id, apps[3].id, { absent: true }), 200);
  list = expectStatus(await api(tokens.shro).post(`/api/selection-stages/${written.id}/close`, {}), 200).body;
  expect(list.stages[0].results.map((r) => [r.candidateName, r.outcome])).toEqual([
    ['Ann Able', 'Pass'], ['Ben Bright', 'Pass'], ['Cat Clear', 'Fail'], ['Dan Dim', 'Fail']
  ]);
  // Nobody is told anything at close.
  expect(await prisma.application.count({ where: { status: 'Rejected' } })).toBe(0);

  // The report for EXCO.
  const report = expectStatus(await api(tokens.hro).get(`/api/documents/stages/${written.id}/report`), 200).body;
  expect(report.html).toMatch(/Written test/);
  expect(report.html).toMatch(/Ann Able/);

  // EXCO approves with a change: Ben struck off. Cat, Dan and Ben are rejected, their thank-you held.
  expect(expectStatus(await decide(written.id, { decision: 'ApprovedWithChanges', struckOff: [apps[2].id] }), 422).body.error).toBeTruthy();
  expectStatus(await decide(written.id, { decision: 'ApprovedWithChanges', struckOff: [apps[1].id], excoReference: 'EXCO MIN 40/2027' }), 201);
  const after = await prisma.application.findMany({ orderBy: { id: 'asc' } });
  expect(after.map((a) => a.status)).toEqual(['Shortlisted', 'Rejected', 'Rejected', 'Rejected']);
  expect(after.slice(1).every((a) => a.regretHeldAt && a.statusBeforeRejection === 'Shortlisted')).toBe(true);
  expect(await prisma.candidateNotification.count({ where: { type: 'ApplicationRejected' } })).toBe(0);
  expect((await prisma.selectionStage.findUnique({ where: { id: written.id } })).scheduledAt.toISOString()).toBe('2027-01-10T06:00:00.000Z');
  expect((await prisma.selectionStage.findUnique({ where: { id: written.id } })).status).toBe('Decided');

  // Medical: an assessor records fit / unfit on their link.
  list = expectStatus(await api(tokens.shro).post(`/api/selection-stages/${medical.id}/assessors`, { name: 'dr mary okello', email: 'mary@example.com' }), 200).body;
  expect(list.stages[1].assessors[0].name).toBe('Dr Mary Okello');
  expectStatus(await api(tokens.shro).post(`/api/selection-stages/${medical.id}/invite`, { scheduledAt: '2027-01-12T09:00', venue: 'UCAA Clinic' }), 200);
  // Only Ann is still in the running.
  expect(await prisma.candidateNotification.count({ where: { type: 'StageInvitation', channel: 'InApp' } })).toBe(5);
  const assessor = await prisma.selectionStageAssessor.findFirst();
  expect(expectStatus(await request(app).get(`/api/stage-panel/${assessor.token}`), 401).body.code).toBe('VERIFICATION_REQUIRED');
  const doctor = assessorSession(assessor);
  const view = expectStatus(await doctor.get(), 200).body;
  expect(view.candidates.map((c) => c.candidateName)).toEqual(['Ann Able']);
  expect(expectStatus(await api(tokens.shro).post(`/api/selection-stages/${medical.id}/close`, {}), 422).body.code).toBe('STAGE_NOT_READY');
  expectStatus(await doctor.put(`/candidates/${apps[0].id}`, { fit: true, comment: 'Fit for duty', submit: true }), 200);
  list = expectStatus(await api(tokens.shro).post(`/api/selection-stages/${medical.id}/close`, {}), 200).body;
  expect(list.stages[1].results[0]).toEqual(expect.objectContaining({ fit: true, outcome: 'Pass', recordedBy: 'Assessors (average)' }));
  // Once closed the assessor's link opens only the report, for them to sign
  // (17 Dec 2026) - frozen at the close; HR sees it signed, the Word copy blank.
  let signing = expectStatus(await doctor.get(), 200).body;
  expect(signing).toEqual(expect.objectContaining({ signingOnly: true }));
  expect(signing.report).toEqual(expect.objectContaining({ version: 1, signedCount: 0, mySignedAt: null }));
  expect(signing.report.html).toContain('Awaiting signature');
  expectStatus(await doctor.put(`/candidates/${apps[0].id}`, { fit: false, submit: true }), 410);
  expect(expectStatus(await doctor.post('/report/sign'), 200).body.report).toEqual(expect.objectContaining({ signedCount: 1, complete: true }));
  expect(expectStatus(await doctor.post('/report/sign'), 200).body.message).toMatch(/already signed/);
  expect(await prisma.reportSignature.count()).toBe(1);
  const hrReport = expectStatus(await api(tokens.hro).get(`/api/documents/stages/${medical.id}/report`), 200).body;
  expect(hrReport.signing).toEqual(expect.objectContaining({ version: 1, signedCount: 1, complete: true }));
  expect(hrReport.html).toContain('Signed electronically');
  const word = await request(app).get(`/api/documents/stages/${medical.id}/report?format=docx`).set('Authorization', `Bearer ${tokens.hro}`);
  expect(word.status).toBe(200);
  expect(word.headers['content-type']).toContain('wordprocessingml');
  const wordPreview = expectStatus(await api(tokens.hro).get(`/api/documents/stages/${medical.id}/report?format=docx&preview=1`), 200).body;
  expect(wordPreview.html).not.toMatch(/Signed electronically|Awaiting signature/);

  // Still no interviews: the medical waits for EXCO.
  expect(expectStatus(await request(app).post(`/api/interviews/vacancies/${vacancy.id}/plan`).set('Authorization', `Bearer ${tokens.shro}`).send({ applicationIds: [apps[0].id] }), 409).body.code)
    .toBe('STAGES_NOT_DECIDED');
  // EXCO sends it back; it reopens for recording.
  expectStatus(await decide(medical.id, { decision: 'Rejected', comments: 'Repeat the eye test, please.', nextStep: 'ReopenStage' }), 201);
  expect((await prisma.selectionStage.findUnique({ where: { id: medical.id } })).status).toBe('Recording');
  expectStatus(await doctor.put(`/candidates/${apps[0].id}`, { fit: true, submit: true }), 200);
  expectStatus(await api(tokens.shro).post(`/api/selection-stages/${medical.id}/close`, {}), 200);
  // Closed again: a second version to sign; the first is kept, set aside.
  signing = expectStatus(await doctor.get(), 200).body;
  expect(signing.report).toEqual(expect.objectContaining({ version: 2, signedCount: 0, mySignedAt: null }));
  expect(await prisma.exerciseReport.count({ where: { kind: 'Stage', sourceId: medical.id, supersededAt: { not: null } } })).toBe(1);
  expectStatus(await decide(medical.id, { decision: 'Approved' }), 201);
  // EXCO's decision carries both files.
  expect(await prisma.excoDecision.findFirst({ where: { stageId: medical.id, decision: 'Approved' } })).toEqual(expect.objectContaining({
    reportName: 'Final report.pdf', documentName: 'EXCO minute.pdf', minuteAddedAt: expect.any(Date)
  }));

  // Every stage decided: the booking gate now waits only for the panel.
  expect(expectStatus(await request(app).post(`/api/interviews/vacancies/${vacancy.id}/plan`).set('Authorization', `Bearer ${tokens.shro}`).send({ applicationIds: [apps[0].id] }), 409).body.code)
    .toBe('PANEL_NOT_APPROVED');
  // No stage can be added once interviews are booked.
  await prisma.interviewRound.create({ data: { applicationId: apps[0].id, roundNumber: 1, scheduledDate: new Date(Date.now() + 86400000), status: 'Scheduled' } });
  expect(expectStatus(await api(tokens.shro).post(base, { name: 'Practical', kind: 'Scored', rule: 'TopN', topN: 1 }), 409).body.code).toBe('INTERVIEWS_BOOKED');

  // Everything is in the audit trail and the vacancy's progress.
  const actions = (await prisma.auditLog.findMany({ where: { entityType: 'Vacancy', entityId: vacancy.id } })).map((a) => a.action);
  expect(actions).toEqual(expect.arrayContaining(['Cut-off stage added: Written test', 'Candidates invited to Written test', 'Written test closed: 2 of 4 passed']));
  const progress = expectStatus(await api(tokens.hro).get(`/api/vacancies/${vacancy.id}/progress`), 200).body;
  expect(progress.steps.find((s) => s.key === 'stages')).toEqual(expect.objectContaining({ detail: '2/2' }));
});
