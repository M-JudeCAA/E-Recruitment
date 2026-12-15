const request = require('supertest');
const app = require('../src/app');
const {
  prisma, resetDatabase, createStaff, createOrg, staffToken, api, expectStatus, createVacancyFromRequisition
} = require('./helpers');
const verification = require('../src/services/committeeVerificationService');

// Interview scoring in the system (UAT, 8 Dec 2026), against the real
// database: the DHRA approves the panel, panelists score through their
// links, the panel closes and writes the results, and the merit list waits
// for EXCO's signed interview report.

let staff;
let tokens;
let vacancy;
let base;
let apps;

const SHEET = [{ id: 'k', label: 'Knowledge', maxMarks: 60 }, { id: 'c', label: 'Communication', maxMarks: 40 }];

beforeEach(async () => {
  await resetDatabase();
  process.env.INTERNAL_EMAIL_DOMAIN = 'caa.co.ug';
  staff = {
    hro: await createStaff('HR_Officer', 'hro@caa.co.ug'),
    shro: await createStaff('Senior_HR_Officer', 'shro@caa.co.ug'),
    phro: await createStaff('Principal_HR_Officer', 'phro@caa.co.ug'),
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
  // Two candidates booked for interview tomorrow.
  apps = [];
  for (const name of ['Ann Strong', 'Bob Weak']) {
    const app = await prisma.application.create({
      data: {
        candidate: { create: { fullName: name, email: `${name.split(' ')[0].toLowerCase()}@example.com`, candidateType: 'External' } },
        vacancy: { connect: { id: vacancy.id } }, status: 'InterviewScheduled', submittedDate: new Date()
      }
    });
    await prisma.interviewRound.create({ data: { applicationId: app.id, roundNumber: 1, scheduledDate: new Date(Date.now() + 86400000), status: 'Scheduled', location: 'Board Room' } });
    apps.push(app);
  }
  base = `/api/interview-panels/vacancies/${vacancy.id}`;
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function setUpApprovedPanel() {
  // The panel follows EXCO's decision on the shortlist (15 Dec 2026).
  expect(expectStatus(await api(tokens.shro).post(base, {}), 409).body.code).toBe('EXCO_SHORTLIST_DECISION_REQUIRED');
  await prisma.excoShortlistApproval.create({
    data: { vacancyId: vacancy.id, documentUrl: '/api/files/exco.pdf', documentName: 'EXCO.pdf', documentHash: 'x'.repeat(64), uploadedById: staff.hro.id }
  });
  expectStatus(await api(tokens.shro).post(base, {}), 200);
  expectStatus(await api(tokens.shro).patch(base, { criteria: SHEET, competencyWeight: 30 }), 200);
  // Three who score and a secretary, who doesn't (UAT, 14 Dec 2026).
  for (const [i, name] of ['Chair Person', 'Member Two', 'Member Three', 'Secretary Four'].entries()) {
    expectStatus(await api(tokens.shro).post(`${base}/panelists`, { name, email: `p${i}@caa.co.ug`, title: 'Manager Finance', isChair: i === 0 }), 200);
  }
  const panel = expectStatus(await api(tokens.shro).get(base), 200).body.panel;
  expectStatus(await api(tokens.shro).patch(`${base}/panelists/${panel.panelists[3].id}`, { isSecretary: true }), 200);
  expect(expectStatus(await api(tokens.shro).post(`${base}/open`, {}), 422).body.code).toBe('NOMINATION_NOT_APPROVED');
  expectStatus(await api(tokens.shro).post(`${base}/nomination/submit`, {}), 200);
  expect(await prisma.notification.count({ where: { recipientId: staff.dhra.id, taskType: 'InterviewPanelSubmitted', channel: 'InApp' } })).toBe(1);
  expectStatus(await api(tokens.dhra).post(`${base}/nomination/approve`, {}), 200);
}

// A panelist's signed-in session (the cookie a code or Microsoft sign-in sets).
const as = (panelist) => {
  const cookie = `${verification.COOKIE}=${verification.sessionValue(panelist, new Date(), 'interview')}`;
  const url = (path = '') => `/api/interview-panel/${panelist.token}${path}`;
  return {
    get: (path) => request(app).get(url(path)).set('Cookie', cookie),
    put: (path, body) => request(app).put(url(path)).set('Cookie', cookie).send(body),
    post: (path, body) => request(app).post(url(path)).set('Cookie', cookie).send(body)
  };
};

test('panelists score in the system; closing writes the results; the merit list waits for EXCO', async () => {
  await setUpApprovedPanel();
  const everyone = await prisma.interviewPanelist.findMany({ orderBy: { id: 'asc' } });
  const secretary = everyone[3];
  const panelists = everyone.slice(0, 3); // those who score
  // Before scoring: the secretary locks the score sheet on their link; a member's link doesn't work yet.
  expect(expectStatus(await api(tokens.shro).post(`${base}/open`, {}), 422).body.code).toBe('SHEET_NOT_LOCKED');
  expectStatus(await as(panelists[1]).get(), 410);
  expect(expectStatus(await as(secretary).get(), 200).body.setup).toEqual(expect.objectContaining({ canEditSheet: true, canOpen: false }));
  expectStatus(await as(secretary).post('/sheet/lock', {}), 200);
  expect(expectStatus(await api(tokens.shro).patch(base, { competencyWeight: 20 }), 409).body.code).toBe('SHEET_LOCKED');
  // The chair opens scoring from their link.
  expect(expectStatus(await as(panelists[0]).post('/open', {}), 200).body.stage).toBe('Scoring');
  expect((await prisma.interviewPanel.findFirst()).sheetLockedBy).toBe('Secretary Four (secretary)');
  const rounds = await prisma.interviewRound.findMany({ orderBy: { id: 'asc' } });
  expect(rounds.every((r) => r.panelId)).toBe(true);

  // The link alone opens nothing; a session made for the committee doesn't either.
  expect(expectStatus(await request(app).get(`/api/interview-panel/${panelists[0].token}`), 401).body.code).toBe('VERIFICATION_REQUIRED');
  const committeeCookie = `${verification.COOKIE}=${verification.sessionValue(panelists[0])}`;
  expectStatus(await request(app).get(`/api/interview-panel/${panelists[0].token}`).set('Cookie', committeeCookie), 401);

  // Scored though the interview is booked for tomorrow - the candidate is there.
  const view = expectStatus(await as(panelists[0]).get(), 200).body;
  expect(view.candidates).toHaveLength(2);
  const [ann, bob] = rounds;
  // Ann: 90, 88, 86 -> oral 88. Bob: 50, 55, 70 - 20 apart, no review any more (14 Dec 2026).
  const marks = { [ann.id]: [[54, 36], [52, 36], [50, 36]], [bob.id]: [[30, 20], [33, 22], [42, 28]] };
  for (const [i, p] of panelists.entries()) {
    for (const r of [ann, bob]) {
      const [k, c] = marks[r.id][i];
      expectStatus(await as(p).post(`/candidates/${r.id}/submit`, { marks: { k, c } }), 200);
      if (i === 0) {
        // Private until everyone has scored.
        expect(expectStatus(await as(p).get(`/candidates/${r.id}`), 200).body.panel).toBeNull();
      }
    }
  }
  // The secretary doesn't score.
  expect(expectStatus(await as(secretary).post(`/candidates/${ann.id}/submit`, { marks: { k: 50, c: 30 } }), 403).body.code).toBe('SECRETARY_DOES_NOT_SCORE');

  // Not closable yet: nobody has a competency score.
  let res = expectStatus(await api(tokens.shro).post(`${base}/close`, {}), 422);
  expect(res.body.blockers).toEqual(expect.objectContaining({ competency: ['Ann Strong', 'Bob Weak'] }));

  // Member Three lowers their submitted marks, with the reason (kept): 70 -> 66.
  expectStatus(await as(panelists[2]).put(`/candidates/${bob.id}/revise`, { marks: { k: 40, c: 26 }, reason: 'Agreed the budgeting answer was weak' }), 200);
  expect(await prisma.interviewScoreChange.count()).toBe(2);

  // HR enters the competency scores with the signed sheet.
  for (const [r, s] of [[ann, 80], [bob, 60]]) {
    expectStatus(await request(app).put(`${base}/rounds/${r.id}/competency`).set('Authorization', `Bearer ${tokens.hro}`)
      .field('score', String(s)).attach('sheet', Buffer.from('%PDF-1.4 result sheet'), { filename: 'Competency.pdf', contentType: 'application/pdf' }), 200);
  }
  // A paper result can't be recorded for a panel-scored interview.
  await prisma.interviewRound.update({ where: { id: ann.id }, data: { scheduledDate: new Date(Date.now() - 3600000) } });
  res = await request(app).patch(`/api/interviews/${ann.id}/results`).set('Authorization', `Bearer ${tokens.hro}`)
    .field('score', '90').field('recommendation', 'Shortlist').attach('scoreSheet', Buffer.from('%PDF-1.4 x'), { filename: 's.pdf', contentType: 'application/pdf' });
  expect(expectStatus(res, 409).body.code).toBe('SCORED_BY_PANEL');

  const closed = expectStatus(await api(tokens.shro).post(`${base}/close`, {}), 200).body.panel;
  expect(closed.status).toBe('Closed');
  // Ann: 88 x 0.7 + 80 x 0.3 = 85.6 -> Interviewed. Bob: (50 + 55 + 66) / 3 = 57, 57 x 0.7 + 60 x 0.3 = 57.9 -> not successful, but nobody is told until EXCO decides.
  const after = await prisma.interviewRound.findMany({ orderBy: { id: 'asc' }, include: { application: true } });
  expect(after[0]).toEqual(expect.objectContaining({ status: 'Completed', oralScore: 88, score: 85.6, recommendation: 'Shortlist' }));
  expect(after[0].application.status).toBe('Interviewed');
  expect(after[1]).toEqual(expect.objectContaining({ oralScore: 57, score: 57.9, recommendation: 'Reject' }));
  expect(after[1].application.status).toBe('Interviewed');
  expect(await prisma.candidateNotification.count({ where: { type: 'ApplicationRejected' } })).toBe(0);
  // The link has closed.
  expectStatus(await as(panelists[0]).get(), 410);

  // The report, from the scores.
  const report = expectStatus(await api(tokens.hro).get(`/api/documents/vacancies/${vacancy.id}/interview-report`), 200).body;
  expect(report.html).toContain('ORAL INTERVIEW REPORT');
  expect(report.html).toContain('Ann Strong');
  expect(report.html).toContain('85.6');
  expect(report.html).toContain('Agreed the budgeting answer was weak');

  // The merit list is EXCO's decision on the report (15 Dec 2026).
  res = await api(tokens.shro).post(`/api/applications/vacancies/${vacancy.id}/merit-list`, {
    applicationIds: [apps[0].id], applicationRankVersions: { [apps[0].id]: 0 }
  });
  expect(expectStatus(res, 409).body.code).toBe('EXCO_REPORT_APPROVAL_REQUIRED');
  expectStatus(await request(app).post(`${base}/exco-approval`).set('Authorization', `Bearer ${tokens.hro}`)
    .field('excoReference', 'EXCO 51/2026').attach('document', Buffer.from('%PDF-1.4 signed report'), { filename: 'Report.pdf', contentType: 'application/pdf' }), 201);
  // EXCO's approval settles Bob: rejected, his thank-you held until the vacancy is filled or closed (14 Dec 2026); none for Ann.
  const bobAfter = await prisma.application.findUnique({ where: { id: apps[1].id } });
  expect(bobAfter.status).toBe('Rejected');
  expect(bobAfter.regretHeldAt).not.toBeNull();
  expect(await prisma.candidateNotification.count({ where: { candidateId: apps[1].candidateId, type: 'ApplicationRejected' } })).toBe(0);
  expect(await prisma.candidateNotification.count({ where: { candidateId: apps[0].candidateId, type: 'ApplicationRejected' } })).toBe(0);
  // Ann is on the approved merit list at once - nothing to propose or approve.
  const annAfter = await prisma.application.findUnique({ where: { id: apps[0].id } });
  expect(annAfter).toEqual(expect.objectContaining({ meritRank: 1, meritListStatus: 'Primary', meritStatus: 'Approved' }));
  const board = expectStatus(await api(tokens.hro).get(`/api/applications/vacancies/${vacancy.id}/merit-list`), 200).body;
  expect(board).toEqual(expect.objectContaining({ state: 'Approved', fromExco: true }));
  res = await api(tokens.shro).post(`/api/applications/vacancies/${vacancy.id}/merit-list`, {
    applicationIds: [apps[0].id], applicationRankVersions: { [apps[0].id]: annAfter.rankVersion }
  });
  expect(expectStatus(res, 409).body.code).toBe('MERIT_FROM_EXCO');
});
