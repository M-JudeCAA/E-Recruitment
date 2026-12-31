const request = require('supertest');
const app = require('../src/app');
const {
  prisma, resetDatabase, createStaff, createOrg, staffToken, api, expectStatus, createVacancyFromRequisition
} = require('./helpers');
const verification = require('../src/services/committeeVerificationService');

// Handing over a place (17 Dec 2026), against the real database: a committee
// member who hadn't submitted asks on their link, a Principal HR Officer
// approves - their applicants go to the person taking over, their draft
// ratings go; an interview panelist's submitted marks stay in the seat, and
// the substitute can't score that candidate again.

let staff;
let tokens;
let vacancy;
let apps;

beforeEach(async () => {
  await resetDatabase();
  process.env.INTERNAL_EMAIL_DOMAIN = 'caa.co.ug';
  staff = {
    hro: await createStaff('HR_Officer', 'hro@caa.co.ug'),
    shro: await createStaff('Senior_HR_Officer', 'shro@caa.co.ug'),
    phro: await createStaff('Principal_HR_Officer', 'phro@caa.co.ug')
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
  for (const name of ['Ann Able', 'Ben Bright']) {
    apps.push(await prisma.application.create({
      data: {
        candidate: { create: { fullName: name, email: `${name.split(' ')[0].toLowerCase()}@example.com`, candidateType: 'External' } },
        vacancy: { connect: { id: vacancy.id } }, status: 'UnderReview', submittedDate: new Date()
      }
    }));
  }
});

afterAll(async () => {
  await prisma.$disconnect();
});

const link = (scope, kind, member) => {
  const cookie = `${verification.COOKIE}=${verification.sessionValue(member, new Date(), scope)}`;
  const url = (path = '') => `/api/${kind}/${member.token}${path}`;
  return {
    get: (path) => request(app).get(url(path)).set('Cookie', cookie),
    post: (path, body) => request(app).post(url(path)).set('Cookie', cookie).send(body || {}),
    put: (path, body) => request(app).put(url(path)).set('Cookie', cookie).send(body || {}),
    delete: (path) => request(app).delete(url(path)).set('Cookie', cookie)
  };
};

test('a committee member hands over their place: asked on the link, approved, their applicants passed on', async () => {
  const criteria = [{ id: 'c1', label: 'Degree in accounting', kind: 'Essential', weight: 5 }];
  const exercise = await prisma.shortlistExercise.create({
    data: { vacancyId: vacancy.id, status: 'Rating', nominationStatus: 'Approved', criteria, createdById: staff.shro.id, sheetLockedAt: new Date() }
  });
  const make = (name, extra = {}) => prisma.shortlistMember.create({
    data: { exerciseId: exercise.id, name, email: `${name.split(' ')[0].toLowerCase()}@caa.co.ug`, token: `tok-${name.split(' ')[0]}`, ...extra }
  });
  const ann = await make('Ann Rater');
  const ben = await make('Ben Chair', { isChair: true });
  await make('Cid Member');
  const assignment = await prisma.shortlistAssignment.create({ data: { memberId: ann.id, applicationId: apps[0].id } });
  await prisma.shortlistRating.create({ data: { assignmentId: assignment.id, criterionId: 'c1', value: 2 } });
  await prisma.shortlistExercise.update({ where: { id: exercise.id }, data: { actingChairs: [{ applicationId: apps[1].id, memberId: ann.id }] } });

  // Ann asks on her link; someone already on the committee can't take it.
  const annLink = link('committee', 'shortlist-panel', ann);
  expect(expectStatus(await annLink.post('/handover', { name: 'Ben Chair', email: 'ben@caa.co.ug', reason: 'I am on sick leave' }), 409).body.code).toBe('ALREADY_A_MEMBER');
  expectStatus(await annLink.post('/handover', { name: 'dora new', email: 'dora@caa.co.ug', reason: 'I am on sick leave' }), 201);
  expect(expectStatus(await annLink.get('/handover'), 200).body.handover).toMatchObject({ name: 'Dora New', email: 'dora@caa.co.ug' });
  expect(expectStatus(await annLink.post('/handover', { name: 'Eve', email: 'eve@caa.co.ug', reason: 'I am on sick leave' }), 409).body.code).toBe('HANDOVER_PENDING');

  // The Principal HR Officers have it in their Inbox and bell; a Senior HR Officer can't approve.
  const inbox = expectStatus(await api(tokens.phro).get('/api/dashboard/inbox'), 200).body;
  const item = (inbox.items || inbox).find((i) => i.key?.startsWith('seat-handover-'));
  expect(item).toMatchObject({ kind: 'Handover approval', vacancyId: vacancy.id });
  const handoverId = Number(item.key.split('-').pop());
  expect(await prisma.notification.count({ where: { recipientId: staff.phro.id, taskType: 'SeatHandoverRequested', taskId: handoverId, channel: 'InApp' } })).toBe(1);
  expect(expectStatus(await api(tokens.shro).patch(`/api/seat-handovers/${handoverId}/approve`), 403).body.code).toBe('HANDOVER_NEEDS_PHRO');

  expectStatus(await api(tokens.phro).patch(`/api/seat-handovers/${handoverId}/approve`), 200);
  const dora = await prisma.shortlistMember.findFirst({ where: { exerciseId: exercise.id, email: 'dora@caa.co.ug' } });
  expect(dora).toMatchObject({ replacesId: ann.id, isChair: false, submittedAt: null });
  expect(await prisma.shortlistMember.findUnique({ where: { id: ann.id } })).toMatchObject({ replacedById: dora.id, replacedAt: expect.any(Date) });
  // Her applicant goes to Dora to rate afresh; the acting chair's place too.
  expect(await prisma.shortlistAssignment.findUnique({ where: { id: assignment.id } })).toMatchObject({ memberId: dora.id });
  expect(await prisma.shortlistRating.count({ where: { assignmentId: assignment.id } })).toBe(0);
  expect((await prisma.shortlistExercise.findUnique({ where: { id: exercise.id } })).actingChairs).toEqual([{ applicationId: apps[1].id, memberId: dora.id }]);
  // The notice is done with once it is dealt with.
  await api(tokens.phro).get('/api/notifications/mine');
  expect(await prisma.notification.count({ where: { taskType: 'SeatHandoverRequested', channel: 'InApp', readAt: null } })).toBe(0);

  // Ann's link is closed; Dora's works and lists the applicant.
  expect(expectStatus(await annLink.get(''), 410).body.code).toBe('SEAT_HANDED_OVER');
  const doraView = expectStatus(await link('committee', 'shortlist-panel', dora).get(''), 200).body;
  expect(JSON.stringify(doraView)).toContain('Ann Able');

  // HR sees who holds each place, who handed over (never their link) and the handover.
  const hr = expectStatus(await api(tokens.hro).get(`/api/shortlist-committee/vacancies/${vacancy.id}`), 200).body.exercise;
  expect(hr.members.map((m) => m.name)).toEqual(expect.arrayContaining(['Ben Chair', 'Cid Member', 'Dora New']));
  expect(hr.members.map((m) => m.name)).not.toContain('Ann Rater');
  expect(hr.formerMembers).toEqual([expect.objectContaining({ name: 'Ann Rater', replacedById: dora.id })]);
  expect(hr.formerMembers[0].token).toBeUndefined();
  expect(hr.members.find((m) => m.name === 'Dora New')).toEqual(expect.objectContaining({ tookOverFrom: 'Ann Rater' }));
  expect(hr.handovers).toEqual([expect.objectContaining({ status: 'Approved', fromName: 'Ann Rater', name: 'Dora New', requestedBy: 'Ann Rater' })]);
  // Ben is unaffected.
  expectStatus(await link('committee', 'shortlist-panel', ben).get(''), 200);
  expect((await prisma.auditLog.findMany({ where: { entityType: 'Vacancy', entityId: vacancy.id } })).map((a) => a.action))
    .toEqual(expect.arrayContaining([expect.stringMatching(/^Handover asked: Ann Rater/), 'Place handed over: Ann Rater to Dora New (shortlisting committee)']));
});

test('an interview panelist hands over: submitted marks stay in the seat, drafts go', async () => {
  const criteria = [{ id: 'a', label: 'Knowledge', maxMarks: 60 }, { id: 'b', label: 'Communication', maxMarks: 40 }];
  const panel = await prisma.interviewPanel.create({
    data: { vacancyId: vacancy.id, status: 'Scoring', nominationStatus: 'Approved', criteria, createdById: staff.shro.id, sheetLockedAt: new Date() }
  });
  const make = (name, extra = {}) => prisma.interviewPanelist.create({
    data: { panelId: panel.id, name, email: `${name.split(' ')[0].toLowerCase()}@caa.co.ug`, token: `p-${name.split(' ')[0]}`, ...extra }
  });
  const pam = await make('Pam Panel', { isChair: true });
  await make('Quin Member');
  await make('Rob Member');
  const rounds = [];
  for (const a of apps) {
    rounds.push(await prisma.interviewRound.create({
      data: { applicationId: a.id, roundNumber: 1, scheduledDate: new Date(Date.now() + 86400000), status: 'Scheduled', panelId: panel.id }
    }));
  }
  await prisma.interviewScore.create({ data: { panelistId: pam.id, interviewRoundId: rounds[0].id, marks: { a: 50, b: 30 }, submittedAt: new Date() } });
  await prisma.interviewScore.create({ data: { panelistId: pam.id, interviewRoundId: rounds[1].id, marks: { a: 20 } } });

  // HR asks; the PHRO approves another's request. Approving at once needs a PHRO.
  const body = { kind: 'Interview', seatId: pam.id, name: 'Sue Sub', email: 'sue@caa.co.ug', title: 'Chief Accountant', reason: 'Pam is away on duty' };
  expect(expectStatus(await api(tokens.shro).post('/api/seat-handovers', { ...body, approveNow: true }), 403).body.code).toBe('HANDOVER_NEEDS_PHRO');
  const asked = expectStatus(await api(tokens.shro).post('/api/seat-handovers', body), 201).body.handover;
  expect(expectStatus(await api(tokens.shro).patch(`/api/seat-handovers/${asked.id}/approve`), 403).body.code).toBe('HANDOVER_NEEDS_PHRO');
  expectStatus(await api(tokens.phro).patch(`/api/seat-handovers/${asked.id}/approve`), 200);

  const sue = await prisma.interviewPanelist.findFirst({ where: { panelId: panel.id, email: 'sue@caa.co.ug' } });
  expect(sue).toMatchObject({ isChair: true, title: 'Chief Accountant', replacesId: pam.id });
  expect(await prisma.interviewScore.count({ where: { panelistId: pam.id } })).toBe(1);

  const sueLink = link('interview', 'interview-panel', sue);
  const view = expectStatus(await sueLink.get(''), 200).body;
  expect(view.candidates.map((c) => c.state)).toEqual(['submitted', 'notStarted']);
  // Panelists score on paper; HR enters Sue's marks (31 Dec 2026) - never over what Pam submitted for the seat.
  const enter = (round, marks) => request(app).put(`/api/interview-panels/vacancies/${vacancy.id}/rounds/${round.id}/panelists/${sue.id}/marks`)
    .set('Authorization', `Bearer ${tokens.hro}`).field('marks', JSON.stringify(marks))
    .attach('sheet', Buffer.from('%PDF-1.4 sheets'), { filename: 'sheets.pdf', contentType: 'application/pdf' });
  expect(expectStatus(await enter(rounds[0], { a: 10, b: 10 }), 409).body.code).toBe('SEAT_ALREADY_SCORED');
  expectStatus(await enter(rounds[1], { a: 40, b: 30 }), 200);

  // HR's panel: the seat counts the marks Pam submitted; she is listed as handed over.
  const hr = expectStatus(await api(tokens.hro).get(`/api/interview-panels/vacancies/${vacancy.id}`), 200).body.panel;
  expect(hr.formerPanelists).toEqual([expect.objectContaining({ name: 'Pam Panel', scored: 1 })]);
  // Sue holds the seat: Pam's submitted candidate and her own both count there.
  expect(hr.panelists.find((p) => p.name === 'Sue Sub')).toEqual(expect.objectContaining({ scored: 2, tookOverFrom: 'Pam Panel' }));
  expect(hr.rounds.find((r) => r.roundId === rounds[0].id).counted).toBe(1);

  // The vacancy's progress still reads (assessor counts leave out who handed over).
  expectStatus(await api(tokens.hro).get(`/api/vacancies/${vacancy.id}/progress`), 200);
});
