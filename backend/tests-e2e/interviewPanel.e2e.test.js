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
    manager: await createStaff('Manager', 'manager@caa.co.ug'),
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
  // The final interview split into named assessments, each a share of the final mark (15 Dec 2026).
  const assessments = [{ id: 'psy', label: 'Psychometric test', weight: 20 }, { id: 'prac', label: 'Practical test', weight: 10 }];
  expect(expectStatus(await api(tokens.shro).patch(base, { assessments: [...assessments, { label: 'Presentation', weight: 25 }] }), 400).body.error)
    .toMatch(/at most 50% of the final mark together/);
  expectStatus(await api(tokens.shro).patch(base, { criteria: SHEET, assessments }), 200);
  // Three who score and a secretary, who doesn't (UAT, 14 Dec 2026).
  for (const [i, name] of ['Chair Person', 'Member Two', 'Member Three', 'Secretary Four'].entries()) {
    expectStatus(await api(tokens.shro).post(`${base}/panelists`, { name, email: `p${i}@caa.co.ug`, title: 'Manager Finance', isChair: i === 0 }), 200);
  }
  const panel = expectStatus(await api(tokens.shro).get(base), 200).body.panel;
  expectStatus(await api(tokens.shro).patch(`${base}/panelists/${panel.panelists[3].id}`, { isSecretary: true }), 200);
  expect(expectStatus(await api(tokens.shro).post(`${base}/open`, {}), 422).body.code).toBe('NOMINATION_NOT_APPROVED');
  expectStatus(await api(tokens.shro).post(`${base}/nomination/submit`, {}), 200);
  expect(await prisma.notification.count({ where: { recipientId: staff.dhra.id, taskType: 'InterviewPanelSubmitted', channel: 'InApp' } })).toBe(1);
  // The DHRA reviews it in the Inbox; the Manager sees it there, view-only, and is not told.
  const key = `interview-panel-${panel.id}`;
  const dhraItem = expectStatus(await api(tokens.dhra).get('/api/dashboard/inbox'), 200).body.items.find((i) => i.key === key);
  expect(dhraItem.review).toEqual({ type: 'interviewPanel', vacancyId: vacancy.id, panelId: panel.id });
  const managerItem = expectStatus(await api(tokens.manager).get('/api/dashboard/inbox'), 200).body.items.find((i) => i.key === key);
  expect(managerItem).toMatchObject({ viewOnly: true, info: true, notice: null });
  expect(await prisma.notification.count({ where: { recipientId: staff.manager.id, taskType: 'InterviewPanelSubmitted' } })).toBe(0);
  const pending = expectStatus(await api(tokens.manager).get('/api/interview-panels/nominations/pending'), 200).body;
  expect(pending.map((p) => p.panelId)).toEqual([panel.id]);
  expectStatus(await api(tokens.manager).post(`${base}/nomination/approve`, {}), 403);
  expectStatus(await api(tokens.dhra).post(`${base}/nomination/approve`, {}), 200);
}

// A panelist's signed-in session (the cookie a code or Microsoft sign-in sets).
const as = (panelist) => {
  const cookie = `${verification.COOKIE}=${verification.sessionValue(panelist, new Date(), 'interview')}`;
  const url = (path = '') => `/api/interview-panel/${panelist.token}${path}`;
  return {
    get: (path) => request(app).get(url(path)).set('Cookie', cookie),
    put: (path, body) => request(app).put(url(path)).set('Cookie', cookie).send(body),
    post: (path, body) => request(app).post(url(path)).set('Cookie', cookie).send(body),
    putForm: (path) => request(app).put(url(path)).set('Cookie', cookie)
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
  expect(expectStatus(await api(tokens.shro).patch(base, { assessments: [] }), 409).body.code).toBe('SHEET_LOCKED');
  // The chair opens scoring from their link.
  expect(expectStatus(await as(panelists[0]).post('/open', {}), 200).body.stage).toBe('Scoring');
  expect((await prisma.interviewPanel.findFirst()).sheetLockedBy).toBe('Secretary Four (secretary)');
  const rounds = await prisma.interviewRound.findMany({ orderBy: { id: 'asc' } });
  expect(rounds.every((r) => r.panelId)).toBe(true);

  // The link alone opens nothing; a session made for the committee doesn't either.
  expect(expectStatus(await request(app).get(`/api/interview-panel/${panelists[0].token}`), 401).body.code).toBe('VERIFICATION_REQUIRED');
  const committeeCookie = `${verification.COOKIE}=${verification.sessionValue(panelists[0])}`;
  expectStatus(await request(app).get(`/api/interview-panel/${panelists[0].token}`).set('Cookie', committeeCookie), 401);

  // Panelists score on paper; the secretary enters their marks (31 Dec 2026) -
  // though the interview is booked for tomorrow: the candidate is there.
  const view = expectStatus(await as(panelists[0]).get(), 200).body;
  expect(view.candidates).toHaveLength(2);
  const [ann, bob] = rounds;
  expect(expectStatus(await as(panelists[0]).post(`/candidates/${ann.id}/submit`, { marks: { k: 50, c: 30 } }), 403).body.code).toBe('SECRETARY_ENTERS_MARKS');
  const sheets = () => [Buffer.from('%PDF-1.4 oral sheets'), { filename: 'Oral sheets.pdf', contentType: 'application/pdf' }];
  const enter = (r, p, marks) => as(secretary).putForm(`/candidates/${r.id}/panelists/${p.id}/marks`).field('marks', JSON.stringify(marks));
  // A member can't enter marks; the first entry for a candidate needs the signed sheets.
  expectStatus(await as(panelists[1]).putForm(`/candidates/${ann.id}/panelists/${panelists[1].id}/marks`).field('marks', JSON.stringify({ k: 50, c: 30 })).attach('sheet', ...sheets()), 403);
  expect(expectStatus(await enter(ann, panelists[0], { k: 54, c: 36 }), 400).body.code).toBe('SHEET_REQUIRED');
  // Ann: 90, 88, 86 -> oral 88. Bob: 50, 55, 70 - 20 apart, no review any more (14 Dec 2026).
  const marks = { [ann.id]: [[54, 36], [52, 36], [50, 36]], [bob.id]: [[30, 20], [33, 22], [42, 28]] };
  for (const r of [ann, bob]) {
    for (const [i, p] of panelists.entries()) {
      const [k, c] = marks[r.id][i];
      const req = enter(r, p, { k, c });
      expectStatus(await (i === 0 ? req.attach('sheet', ...sheets()) : req), 200);
    }
  }
  expect((await prisma.interviewRound.findUnique({ where: { id: ann.id } })).scoreSheetName).toBe('Oral sheets.pdf');
  // The panelist sees the marks entered for them.
  expect(expectStatus(await as(panelists[1]).get(`/candidates/${ann.id}`), 200).body.mine).toEqual(expect.objectContaining({ marks: { k: 52, c: 36 }, submitted: true }));
  // The secretary is no scorer.
  expectStatus(await enter(ann, secretary, { k: 50, c: 30 }), 404);

  // Not closable yet: no assessment marks.
  let res = expectStatus(await api(tokens.shro).post(`${base}/close`, {}), 422);
  expect(res.body.blockers).toEqual(expect.objectContaining({
    assessments: ['Ann Strong (Psychometric test, Practical test)', 'Bob Weak (Psychometric test, Practical test)']
  }));

  // Member Three says a mark is wrong; the secretary corrects it, with the reason (kept): 70 -> 66.
  expectStatus(await as(panelists[2]).post('/marks/query', { reason: 'I gave Bob 40 for knowledge, not 42' }), 200);
  expect(expectStatus(await enter(bob, panelists[2], { k: 40, c: 26 }), 400).body.code).toBe('REASON_REQUIRED');
  expectStatus(await enter(bob, panelists[2], { k: 40, c: 26 }).field('reason', 'Agreed the budgeting answer was weak'), 200);
  expect(await prisma.interviewScoreChange.count()).toBe(2);
  expect((await prisma.interviewPanelist.findUnique({ where: { id: panelists[2].id } })).marksQuery).toBeNull();

  // The secretary enters the psychometric marks on their link, with the signed sheet; a member can't.
  const sheetPdf = () => [Buffer.from('%PDF-1.4 result sheet'), { filename: 'Psychometric.pdf', contentType: 'application/pdf' }];
  expectStatus(await as(panelists[1]).putForm(`/candidates/${ann.id}/assessments/psy`).field('score', '90').attach('sheet', ...sheetPdf()), 403);
  expect(expectStatus(await as(secretary).putForm(`/candidates/${ann.id}/assessments/psy`).field('score', '90'), 400).body.code).toBe('SHEET_REQUIRED');
  for (const [r, s] of [[ann, 90], [bob, 70]]) {
    expectStatus(await as(secretary).putForm(`/candidates/${r.id}/assessments/psy`).field('score', String(s)).attach('sheet', ...sheetPdf()), 200);
  }
  res = expectStatus(await api(tokens.shro).post(`${base}/close`, {}), 422);
  expect(res.body.blockers.assessments).toEqual(['Ann Strong (Practical test)', 'Bob Weak (Practical test)']);
  // HR enters the practical marks when the secretary can't.
  for (const [r, s] of [[ann, 60], [bob, 40]]) {
    expectStatus(await request(app).put(`${base}/rounds/${r.id}/assessments/prac`).set('Authorization', `Bearer ${tokens.hro}`)
      .field('score', String(s)).attach('sheet', Buffer.from('%PDF-1.4 result sheet'), { filename: 'Practical.pdf', contentType: 'application/pdf' }), 200);
  }
  const marked = await prisma.interviewRound.findUnique({ where: { id: ann.id } });
  expect(marked.assessmentMarks).toEqual({
    psy: expect.objectContaining({ mark: 90, by: 'Secretary Four (secretary)', sheetName: 'Psychometric.pdf' }),
    prac: expect.objectContaining({ mark: 60, sheetName: 'Practical.pdf', byStaffId: staff.hro.id })
  });
  // A paper result can't be recorded for a panel-scored interview.
  await prisma.interviewRound.update({ where: { id: ann.id }, data: { scheduledDate: new Date(Date.now() - 3600000) } });
  res = await request(app).patch(`/api/interviews/${ann.id}/results`).set('Authorization', `Bearer ${tokens.hro}`)
    .field('score', '90').field('recommendation', 'Shortlist').attach('scoreSheet', Buffer.from('%PDF-1.4 x'), { filename: 's.pdf', contentType: 'application/pdf' });
  expect(expectStatus(res, 409).body.code).toBe('SCORED_BY_PANEL');

  // Not closed until every panelist has confirmed the marks entered for them.
  res = expectStatus(await as(secretary).post('/close', {}), 409);
  expect(res.body).toEqual(expect.objectContaining({ code: 'MARKS_NOT_CONFIRMED', unconfirmed: panelists.map((p) => p.name) }));
  for (const p of panelists) expectStatus(await as(p).post('/marks/confirm', {}), 200);
  const closed = expectStatus(await api(tokens.shro).post(`${base}/close`, {}), 200).body.panel;
  expect(closed.status).toBe('Closed');
  // The report is the DHRA's to present to EXCO: told, and an Inbox item to open it.
  expect(await prisma.notification.count({ where: { recipientId: staff.dhra.id, taskType: 'InterviewReportReady', taskId: vacancy.id, channel: 'InApp' } })).toBe(1);
  const presenting = expectStatus(await api(tokens.dhra).get('/api/dashboard/inbox'), 200).body.items.find((i) => i.key === `vacancy-${vacancy.id}-presentInterviewReport`);
  expect(presenting).toMatchObject({ kind: 'Present to EXCO', review: expect.objectContaining({ type: 'exco', report: 'Interview' }) });
  // Ann: 88 x 0.7 + 90 x 0.2 + 60 x 0.1 = 85.6 -> Interviewed. Bob: (50 + 55 + 66) / 3 = 57, 57 x 0.7 + 70 x 0.2 + 40 x 0.1 = 57.9 -> not successful, but nobody is told until EXCO decides.
  const after = await prisma.interviewRound.findMany({ orderBy: { id: 'asc' }, include: { application: true } });
  expect(after[0]).toEqual(expect.objectContaining({ status: 'Completed', oralScore: 88, score: 85.6, recommendation: 'Shortlist' }));
  expect(after[0].application.status).toBe('Interviewed');
  expect(after[1]).toEqual(expect.objectContaining({ oralScore: 57, score: 57.9, recommendation: 'Reject' }));
  expect(after[1].application.status).toBe('Interviewed');
  expect(await prisma.candidateNotification.count({ where: { type: 'ApplicationRejected' } })).toBe(0);
  // The link now opens only the report, frozen at the close, for the panel to sign (17 Dec 2026):
  // every panelist and the secretary sign it.
  const toSign = expectStatus(await as(panelists[0]).get(), 200).body;
  expect(toSign).toEqual(expect.objectContaining({ signingOnly: true }));
  expect(toSign.report).toEqual(expect.objectContaining({ version: 1, signedCount: 0, mySignedAt: null }));
  expect(toSign.report.signers).toHaveLength(4);
  expect(expectStatus(await as(panelists[0]).post('/report/sign', {}), 200).body.report.signedCount).toBe(1);

  // The report, from the scores.
  const report = expectStatus(await api(tokens.hro).get(`/api/documents/vacancies/${vacancy.id}/interview-report`), 200).body;
  expect(report.signing).toEqual(expect.objectContaining({ signedCount: 1, complete: false }));
  expect(report.html).toContain('ORAL INTERVIEW REPORT');
  expect(report.html).toContain('Ann Strong');
  expect(report.html).toContain('85.6');
  expect(report.html).toContain('Psychometric test (20%)');
  expect(report.html).toContain('the oral interview (70%), the psychometric test (20%) and the practical test (10%)');
  expect(report.html).toContain('Agreed the budgeting answer was weak');

  // The merit list is EXCO's decision on the report (15 Dec 2026).
  res = await api(tokens.shro).post(`/api/applications/vacancies/${vacancy.id}/merit-list`, {
    applicationIds: [apps[0].id], applicationRankVersions: { [apps[0].id]: 0 }
  });
  expect(expectStatus(res, 409).body.code).toBe('EXCO_REPORT_APPROVAL_REQUIRED');
  expectStatus(await request(app).post(`${base}/exco-approval`).set('Authorization', `Bearer ${tokens.hro}`)
    .field('excoReference', 'EXCO 51/2026').attach('report', Buffer.from('%PDF-1.4 final report'), { filename: 'Report.pdf', contentType: 'application/pdf' })
    .attach('minute', Buffer.from('%PDF-1.4 EXCO minute'), { filename: 'Minute.pdf', contentType: 'application/pdf' }), 201);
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
