jest.mock('../src/config/db', () => require('./__mocks__/db'));
jest.mock('../src/utils/mailer', () => ({ sendMail: jest.fn() }));
jest.mock('../src/realtime/dashboardSocket', () => ({ broadcastDashboardEvent: jest.fn() }));
// The member's two-step sign-in has its own suite (committeeVerification.test.js);
// here every link is already signed in.
jest.mock('../src/services/committeeVerificationService', () => ({
  ...jest.requireActual('../src/services/committeeVerificationService'), isVerified: jest.fn(() => true)
}));

const prisma = require('../src/config/db');
const { sendMail } = require('../src/utils/mailer');
const hr = require('../src/controllers/shortlistCommitteeController');
const panel = require('../src/controllers/shortlistPanelController');
const vacancyController = require('../src/controllers/vacancyController');

function mockRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  res.sendFile = jest.fn();
  return res;
}

const E1 = { id: 'e1e1e1', kind: 'Essential', label: 'Degree', weight: 1 };
const D1 = { id: 'd1d1d1', kind: 'Desirable', label: 'Masters', weight: 1 };
const VACANCY = { id: 3, jobRef: 'UCAA/1', title: 'Air Traffic Controller', positionsRequired: 1, deadline: new Date('2020-01-01'), reviewStartedAt: new Date() };
const MEMBERS = [
  { id: 1, name: 'Chair Person', email: 'chair@example.test', isChair: true, token: 't1', submittedAt: new Date() },
  { id: 2, name: 'Member Two', email: 'two@example.test', isChair: false, token: 't2', submittedAt: new Date() },
  { id: 3, name: 'Member Three', email: 'three@example.test', isChair: false, token: 't3', submittedAt: new Date() }
];

function exercise(overrides = {}) {
  return { id: 7, vacancyId: 3, status: 'Setup', nominationStatus: 'Draft', criteria: [E1, D1], ratersPerApplicant: 3, calibrationCount: 10, members: MEMBERS, decisions: [], ...overrides };
}

// Assignments with ratings: votes[applicationId] = [[e1, d1] per member 1..3].
function assignmentsFor(votes) {
  return Object.entries(votes).flatMap(([applicationId, perMember]) => perMember.map(([e1, d1], i) => ({
    id: Number(applicationId) * 10 + i, memberId: MEMBERS[i].id, applicationId: Number(applicationId), conflictAt: null,
    member: MEMBERS[i],
    ratings: [{ criterionId: 'e1e1e1', value: e1, comment: null }, { criterionId: 'd1d1d1', value: d1, comment: null }]
  })));
}

function appsFor(ids) {
  return ids.map((id) => ({ id, status: 'UnderReview', rankVersion: 0, candidate: { fullName: `Candidate ${id}`, workExperience: [] } }));
}

const params = { vacancyId: '3' };
const staff = { user: { id: 50 } };

beforeEach(() => {
  jest.clearAllMocks();
  prisma.vacancy.findUnique.mockResolvedValue(VACANCY);
  prisma.shortlistExercise.findUnique.mockResolvedValue(exercise());
  prisma.shortlistExercise.updateMany.mockResolvedValue({ count: 1 });
  prisma.application.findMany.mockResolvedValue([]);
  prisma.application.count.mockResolvedValue(0);
  prisma.shortlistAssignment.findMany.mockResolvedValue([]);
  prisma.staffUser.findFirst.mockResolvedValue(null);
  prisma.application.findFirst.mockResolvedValue(null);
  prisma.$transaction = jest.fn((arg) => (typeof arg === 'function' ? arg(prisma) : Promise.all(arg)));
  sendMail.mockResolvedValue({ messageId: 'x' });
});

describe('the DHRA approves the nomination', () => {
  const call = async (fn, user, body = {}) => {
    const res = mockRes();
    await fn({ user, params, body, method: 'POST', originalUrl: '/x' }, res);
    return res;
  };
  const hro = { id: 50, role: 'Senior_HR_Officer' };
  const dhra = { id: 60, role: 'Director' };

  beforeEach(() => {
    prisma.delegation.findFirst.mockResolvedValue(null);
    prisma.staffUser.findMany.mockResolvedValue([{ id: 60 }]);
  });

  test('HR submits it and every Director is told', async () => {
    const res = await call(hr.submitNomination, hro);
    expect(res.status).not.toHaveBeenCalled();
    expect(prisma.shortlistExercise.updateMany).toHaveBeenCalledWith({
      where: { id: 7, nominationStatus: 'Draft' },
      data: expect.objectContaining({ nominationStatus: 'Submitted', nominationSubmittedById: 50 })
    });
    expect(prisma.notification.create).toHaveBeenCalledWith({ data: expect.objectContaining({ recipientId: 60, taskType: 'CommitteeNominationSubmitted' }) });
  });

  test('while it is with the DHRA, HR cannot change the members but the DHRA can, audited', async () => {
    prisma.shortlistExercise.findUnique.mockResolvedValue(exercise({ nominationStatus: 'Submitted', nominationSubmittedById: 50 }));
    process.env.INTERNAL_EMAIL_DOMAIN = 'caa.co.ug';
    let res = await call(hr.addMember, hro, { name: 'Someone New', email: 'new@caa.co.ug' });
    expect(res.status).toHaveBeenCalledWith(409);
    expect(prisma.shortlistMember.create).not.toHaveBeenCalled();

    res = await call(hr.removeMember, dhra);
    res = mockRes();
    await hr.removeMember({ user: dhra, params: { ...params, memberId: '3' }, body: {}, method: 'DELETE', originalUrl: '/x' }, res);
    expect(prisma.shortlistMember.delete).toHaveBeenCalledWith({ where: { id: 3 } });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'DHRA removed a committee member' }) });
  });

  test('the submitter cannot approve their own nomination', async () => {
    prisma.shortlistExercise.findUnique.mockResolvedValue(exercise({ nominationStatus: 'Submitted', nominationSubmittedById: 60 }));
    const res = await call(hr.approveNomination, dhra);
    expect(res.status).toHaveBeenCalledWith(403);
  });

  test('the DHRA approves it, and the submitter is told', async () => {
    prisma.shortlistExercise.findUnique.mockResolvedValue(exercise({ nominationStatus: 'Submitted', nominationSubmittedById: 50 }));
    const res = await call(hr.approveNomination, dhra);
    expect(res.status).not.toHaveBeenCalled();
    expect(prisma.shortlistExercise.updateMany).toHaveBeenCalledWith({
      where: { id: 7, nominationStatus: 'Submitted' },
      data: expect.objectContaining({ nominationStatus: 'Approved', nominationDecidedById: 60 })
    });
    expect(prisma.notification.create).toHaveBeenCalledWith({ data: expect.objectContaining({ recipientId: 50, taskType: 'CommitteeNominationDecided' }) });
  });

  test('returning it needs a reason', async () => {
    prisma.shortlistExercise.findUnique.mockResolvedValue(exercise({ nominationStatus: 'Submitted', nominationSubmittedById: 50 }));
    let res = await call(hr.returnNomination, dhra, { reason: 'no' });
    expect(res.status).toHaveBeenCalledWith(400);
    res = await call(hr.returnNomination, dhra, { reason: 'Add someone from Internal Audit please' });
    expect(prisma.shortlistExercise.updateMany).toHaveBeenCalledWith({
      where: { id: 7, nominationStatus: 'Submitted' },
      data: expect.objectContaining({ nominationStatus: 'Returned', nominationReturnReason: 'Add someone from Internal Audit please' })
    });
  });

  test('an HR change after approval sends the nomination back to Draft', async () => {
    prisma.shortlistExercise.findUnique.mockResolvedValue(exercise({ nominationStatus: 'Approved', sheetLockedAt: new Date() }));
    process.env.INTERNAL_EMAIL_DOMAIN = 'caa.co.ug';
    await call(hr.addMember, hro, { name: 'Someone New', email: 'new@caa.co.ug' });
    expect(prisma.shortlistExercise.update).toHaveBeenCalledWith({ where: { id: 7 }, data: expect.objectContaining({ nominationStatus: 'Draft' }) });
  });
});

describe('committee membership', () => {
  const add = async (body) => {
    const res = mockRes();
    await hr.addMember({ ...staff, params, body }, res);
    return res;
  };

  test('anyone at UCAA may sit on it, HR staff included', async () => {
    process.env.INTERNAL_EMAIL_DOMAIN = 'caa.co.ug';
    const res = await add({ name: 'An HR Officer', email: 'HRO@caa.co.ug' });
    expect(res.status).not.toHaveBeenCalled();
    expect(prisma.shortlistMember.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ email: 'hro@caa.co.ug', externalReason: null })
    });
  });

  test('someone from outside UCAA only with the reason, which is audited', async () => {
    process.env.INTERNAL_EMAIL_DOMAIN = 'caa.co.ug';
    let res = await add({ name: 'Dr Outside', email: 'expert@makerere.ac.ug' });
    expect(res.status).toHaveBeenCalledWith(422);
    expect(res.json.mock.calls[0][0].code).toBe('EXTERNAL_REASON_REQUIRED');
    expect(prisma.shortlistMember.create).not.toHaveBeenCalled();

    res = await add({ name: 'Dr Outside', email: 'expert@makerere.ac.ug', externalReason: 'No UCAA staff hold the ATC licence needed to judge this.' });
    expect(res.status).not.toHaveBeenCalled();
    expect(prisma.shortlistMember.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      externalReason: 'No UCAA staff hold the ATC licence needed to judge this.'
    }) });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'External shortlisting committee member added' }) });
  });

  test('never an applicant for the vacancy', async () => {
    process.env.INTERNAL_EMAIL_DOMAIN = 'caa.co.ug';
    prisma.application.findFirst.mockResolvedValue({ id: 77 });
    const res = await add({ name: 'Applying Officer', email: 'officer@caa.co.ug' });
    expect(res.status).toHaveBeenCalledWith(422);
    expect(res.json.mock.calls[0][0].error).toMatch(/applied for this vacancy/);
    expect(prisma.application.findFirst.mock.calls[0][0].where).toEqual(expect.objectContaining({
      vacancyId: 3, status: { not: 'Draft' }, candidate: { email: 'officer@caa.co.ug' }
    }));
  });

  test('rating needs at least three members and a chair', async () => {
    prisma.shortlistExercise.findUnique.mockResolvedValue(exercise({ members: MEMBERS.slice(0, 2) }));
    const res = mockRes();
    await hr.openRating({ ...staff, params, body: {} }, res);
    expect(res.status).toHaveBeenCalledWith(422);
    expect(prisma.shortlistExercise.updateMany).not.toHaveBeenCalled();
  });

  test('rating opens only once the DHRA has approved the committee', async () => {
    const res = mockRes();
    await hr.openRating({ ...staff, params, body: {} }, res);
    expect(res.status).toHaveBeenCalledWith(422);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'NOMINATION_NOT_APPROVED' }));
  });

  test('opening rating assigns every screened applicant and emails each member their link', async () => {
    prisma.shortlistExercise.findUnique.mockResolvedValue(exercise({ nominationStatus: 'Approved', sheetLockedAt: new Date() }));
    prisma.application.findMany.mockResolvedValue([{ id: 100 }, { id: 101 }]);
    const res = mockRes();
    await hr.openRating({ ...staff, params, body: {} }, res);
    expect(prisma.shortlistAssignment.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([{ memberId: 1, applicationId: 100, calibration: false }]), skipDuplicates: true
    });
    expect(prisma.shortlistAssignment.createMany.mock.calls[0][0].data).toHaveLength(6);
    expect(sendMail).toHaveBeenCalledTimes(3);
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ from: 'public', to: 'chair@example.test', html: expect.stringContaining('/shortlist-panel/t1') }));
  });

  test('rating waits for the application deadline', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ ...VACANCY, deadline: new Date(Date.now() + 86400000) });
    const res = mockRes();
    await hr.openRating({ ...staff, params, body: {} }, res);
    expect(res.status).toHaveBeenCalledWith(422);
  });
});

describe('moving through the stages', () => {
  test('closing rating with members still to submit needs HR to confirm', async () => {
    prisma.shortlistExercise.findUnique.mockResolvedValue(exercise({ status: 'Rating', members: [MEMBERS[0], { ...MEMBERS[1], submittedAt: null }, MEMBERS[2]] }));
    prisma.shortlistAssignment.findMany.mockResolvedValue(MEMBERS.map((m) => ({ memberId: m.id, applicationId: 1 })));
    const res = mockRes();
    await hr.startModeration({ ...staff, params, body: {} }, res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'MEMBERS_NOT_SUBMITTED', pending: ['Member Two'] }));
  });

  test('the exercise cannot close while a dispute is unsettled', async () => {
    prisma.shortlistExercise.findUnique.mockResolvedValue(exercise({ status: 'Moderation' }));
    prisma.shortlistAssignment.findMany.mockResolvedValue(assignmentsFor({ 100: [[2, 3], [1, 3], [0, 3]] }));
    prisma.application.findMany.mockResolvedValue(appsFor([100]));
    const res = mockRes();
    await hr.close({ ...staff, params, body: {} }, res);
    expect(res.status).toHaveBeenCalledWith(422);
    expect(prisma.shortlistExercise.updateMany).not.toHaveBeenCalled();
  });

  test('closing snapshots each applicant\'s rank, band and score (scoring 1)', async () => {
    prisma.shortlistExercise.findUnique.mockResolvedValue(exercise({ status: 'Moderation', scoring: 1 }));
    prisma.shortlistAssignment.findMany.mockResolvedValue(assignmentsFor({
      100: [[2, 3], [2, 3], [2, 3]], // unanimous
      101: [[2, 5], [2, 5], [0, 5]] // majority, better desirable
    }));
    prisma.application.findMany.mockResolvedValue(appsFor([100, 101]));
    const res = mockRes();
    await hr.close({ ...staff, params, body: {} }, res);
    expect(prisma.application.update).toHaveBeenCalledWith({
      where: { id: 100 }, data: expect.objectContaining({ committeeRank: 1, committeeBand: 'Unanimous' })
    });
    expect(prisma.application.update).toHaveBeenCalledWith({
      where: { id: 101 }, data: expect.objectContaining({ committeeRank: 2, committeeBand: 'Majority' })
    });
  });
});

test('closing snapshots each applicant score under scoring 2: essential 70 / desirable 30', async () => {
  prisma.shortlistExercise.findUnique.mockResolvedValue(exercise({ status: 'Moderation', scoring: 2 }));
  prisma.shortlistAssignment.findMany.mockResolvedValue(assignmentsFor({
    100: [[2, 3], [2, 3], [2, 3]], // essential met (70) + desirable 3/5 of 30 (18)
    101: [[0, 5], [0, 5], [0, 5]] // essential not met, by everyone: 0 + 30
  }));
  prisma.application.findMany.mockResolvedValue(appsFor([100, 101]));
  const res = mockRes();
  await hr.close({ ...staff, params, body: {} }, res);
  expect(prisma.application.update).toHaveBeenCalledWith({
    where: { id: 100 }, data: expect.objectContaining({ committeeRank: 1, committeeBand: 'Passed', committeeScore: 88 })
  });
  expect(prisma.application.update).toHaveBeenCalledWith({
    where: { id: 101 }, data: expect.objectContaining({ committeeRank: 2, committeeBand: 'Failed', committeeScore: 30 })
  });
});

describe('covering conflicts', () => {
  // Applicant 100: Member Two and Member Three stood down, leaving only the chair.
  function conflicted() {
    return assignmentsFor({ 100: [[2, 3], [2, 3], [2, 3]] })
      .map((a) => (a.memberId === 1 ? a : { ...a, conflictAt: new Date(), conflictReason: 'Knows the applicant', ratings: [] }));
  }

  test('during rating HR sees applicants left with too few raters, and who could be added', async () => {
    const fourth = { id: 4, name: 'Member Four', email: 'four@example.test', isChair: false, token: 't4', submittedAt: null };
    prisma.shortlistExercise.findUnique.mockResolvedValue(exercise({ status: 'Rating', members: [...MEMBERS, fourth] }));
    prisma.shortlistAssignment.findMany.mockResolvedValue(conflicted());
    prisma.application.findMany.mockResolvedValueOnce([]).mockResolvedValue(appsFor([100]));
    const res = mockRes();
    await hr.get({ ...staff, params }, res);
    const { exercise: ex } = res.json.mock.calls[0][0];
    expect(ex.results).toBeNull();
    expect(ex.coverage).toEqual([expect.objectContaining({ applicationId: 100, available: [{ id: 4, name: 'Member Four' }] })]);
  });

  test('adding a rater assigns them and tells them by email', async () => {
    const fourth = { id: 4, name: 'Member Four', email: 'four@example.test', isChair: false, token: 't4', submittedAt: null };
    prisma.shortlistExercise.findUnique.mockResolvedValue(exercise({ status: 'Rating', members: [...MEMBERS, fourth] }));
    prisma.shortlistAssignment.findMany.mockResolvedValue(conflicted());
    prisma.application.findMany.mockResolvedValue(appsFor([100]));
    const res = mockRes();
    await hr.addAssignment({ ...staff, params, body: { memberId: 4, applicationId: 100 } }, res);
    expect(prisma.shortlistAssignment.createMany).toHaveBeenCalledWith({ data: [{ memberId: 4, applicationId: 100, calibration: false }], skipDuplicates: true });
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ from: 'public', to: 'four@example.test', html: expect.stringContaining('Candidate 100') }));
  });

  test('an acting chair is never the chair, nor someone who stood down from the applicant', async () => {
    prisma.shortlistExercise.findUnique.mockResolvedValue(exercise({ status: 'Moderation' }));
    prisma.shortlistAssignment.findMany.mockResolvedValue(conflicted());
    const asChair = mockRes();
    await hr.setActingChair({ ...staff, params, body: { applicationId: 100, memberId: 1 } }, asChair);
    expect(asChair.status).toHaveBeenCalledWith(422);
    const asConflicted = mockRes();
    await hr.setActingChair({ ...staff, params, body: { applicationId: 100, memberId: 2 } }, asConflicted);
    expect(asConflicted.status).toHaveBeenCalledWith(422);
    expect(prisma.shortlistExercise.update).not.toHaveBeenCalled();
  });

  test('naming an acting chair at moderation saves it and emails them', async () => {
    // The chair (member 1) stood down from applicant 100; members 2 and 3 rated.
    const chairConflicted = assignmentsFor({ 100: [[2, 3], [1, 3], [0, 3]] })
      .map((a) => (a.memberId === 1 ? { ...a, conflictAt: new Date(), conflictReason: 'Relative', ratings: [] } : a));
    prisma.shortlistExercise.findUnique.mockResolvedValue(exercise({ status: 'Moderation' }));
    prisma.shortlistAssignment.findMany.mockResolvedValue(chairConflicted);
    prisma.application.findMany.mockResolvedValue(appsFor([100]));
    const res = mockRes();
    await hr.setActingChair({ ...staff, params, body: { applicationId: 100, memberId: 3 } }, res);
    expect(prisma.shortlistExercise.update).toHaveBeenCalledWith({ where: { id: 7 }, data: { actingChairs: [{ applicationId: 100, memberId: 3 }] } });
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: 'three@example.test', html: expect.stringContaining('in the chair\'s place') }));
  });
});

describe('sending the shortlist to the DHRA (15 Dec 2026)', () => {
  beforeEach(() => {
    prisma.shortlistExercise.findUnique.mockResolvedValue(exercise({ status: 'Closed' }));
    // passedInPool: everyone the committee passed, still in the pool, in its order.
    prisma.application.findMany.mockResolvedValue([
      { id: 100, status: 'UnderReview', committeeRank: 1, candidate: { fullName: 'A' } },
      { id: 101, status: 'UnderReview', committeeRank: 2, candidate: { fullName: 'B' } }
    ]);
    prisma.application.count.mockResolvedValue(0);
    prisma.application.updateMany.mockResolvedValue({ count: 1 });
    prisma.application.findUnique.mockResolvedValue({ id: 100, candidate: { candidateType: 'External' } });
  });

  test('sends everyone the committee passed, in its order, with no number chosen - waiting for EXCO', async () => {
    const res = mockRes();
    await hr.sendToDhra({ ...staff, params, body: {} }, res);
    expect(prisma.application.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { vacancyId: 3, committeeBand: 'Passed', status: { in: ['UnderReview', 'ShortlistProposed'] } }
    }));
    expect(res.json).toHaveBeenCalledWith({ sent: 2, applicationIds: [100, 101] });
    expect(prisma.application.updateMany).toHaveBeenCalledWith({
      where: { id: 101, status: 'UnderReview' },
      data: expect.objectContaining({ rank: 2, status: 'Shortlisted', shortlistProposedById: 50, shortlistApprovedById: 50 })
    });
  });

  test('refuses when nobody passed', async () => {
    prisma.application.findMany.mockResolvedValue([]);
    const res = mockRes();
    await hr.sendToDhra({ ...staff, params, body: {} }, res);
    expect(res.status).toHaveBeenCalledWith(422);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'NOBODY_PASSED' }));
  });

  test('refuses a second send', async () => {
    prisma.application.count.mockResolvedValue(2);
    const res = mockRes();
    await hr.sendToDhra({ ...staff, params, body: {} }, res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(prisma.application.updateMany).not.toHaveBeenCalled();
  });

  test('HR can no longer rank a committee-run vacancy by hand', async () => {
    const res = mockRes();
    await vacancyController.saveRanking({ ...staff, params: { id: '3' }, body: { applicationIds: [102, 100], applicationRankVersions: { 100: 0, 102: 0 } } }, res);
    expect(res.status).toHaveBeenCalledWith(409);
  });
});

describe('a member\'s link', () => {
  const member = (overrides = {}) => ({
    ...MEMBERS[1], submittedAt: null,
    exercise: { ...exercise({ status: 'Rating' }), vacancy: { id: 3, jobRef: 'UCAA/1', title: 'ATC', positionsRequired: 1 } },
    ...overrides
  });

  beforeEach(() => {
    prisma.shortlistMember.findUnique.mockResolvedValue(member());
    prisma.shortlistAssignment.findUnique.mockResolvedValue({ id: 55, memberId: 2, applicationId: 100, conflictAt: null, ratings: [] });
  });

  test('a member sees only their own assignments, never other members\' ratings', async () => {
    prisma.shortlistAssignment.findMany.mockResolvedValue([
      { applicationId: 100, calibration: true, conflictAt: null, ratings: [{ criterionId: 'e1e1e1', value: 2 }], application: { id: 100, candidate: { fullName: 'Candidate 100' } } }
    ]);
    const res = mockRes();
    await panel.view({ params: { token: 't2' } }, res);
    expect(prisma.shortlistAssignment.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { memberId: 2 } }));
    const body = res.json.mock.calls[0][0];
    expect(body.applicants).toEqual([expect.objectContaining({ applicationId: 100, rated: 1, complete: false })]);
    expect(body.disputes).toBeUndefined();
  });

  test('a "Not met" on an essential criterion needs a reason', async () => {
    const res = mockRes();
    await panel.saveRatings({ params: { token: 't2', applicationId: '100' }, body: { ratings: [{ criterionId: 'e1e1e1', value: 0 }] } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(prisma.shortlistRating.upsert).not.toHaveBeenCalled();
  });

  test('ratings are saved against the member\'s own assignment', async () => {
    const res = mockRes();
    await panel.saveRatings({ params: { token: 't2', applicationId: '100' }, body: { ratings: [{ criterionId: 'e1e1e1', value: 2 }, { criterionId: 'd1d1d1', value: 4 }] } }, res);
    expect(prisma.shortlistRating.upsert).toHaveBeenCalledTimes(2);
    expect(prisma.shortlistRating.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { assignmentId_criterionId: { assignmentId: 55, criterionId: 'd1d1d1' } }
    }));
  });

  test('submitted ratings are locked', async () => {
    prisma.shortlistMember.findUnique.mockResolvedValue(member({ submittedAt: new Date() }));
    const res = mockRes();
    await panel.saveRatings({ params: { token: 't2', applicationId: '100' }, body: { ratings: [{ criterionId: 'd1d1d1', value: 4 }] } }, res);
    expect(res.status).toHaveBeenCalledWith(422);
  });

  test('submitting needs every assigned applicant fully rated', async () => {
    prisma.shortlistAssignment.findMany.mockResolvedValue([
      { applicationId: 100, conflictAt: null, ratings: [{ criterionId: 'e1e1e1', value: 2 }], application: { id: 100, candidate: { fullName: 'A' } } }
    ]);
    const res = mockRes();
    await panel.submit({ params: { token: 't2' } }, res);
    expect(res.status).toHaveBeenCalledWith(422);
    expect(prisma.shortlistMember.updateMany).not.toHaveBeenCalled();
  });

  // Rulings come once the chair has ended the discussion (16 Dec 2026).
  const RULING = { status: 'Moderation', rulingStartedAt: new Date(), rulingStartedBy: 'Chair Person' };

  test('only the chair rules on disputes', async () => {
    prisma.shortlistMember.findUnique.mockResolvedValue(member({ exercise: { ...member().exercise, ...RULING } }));
    const res = mockRes();
    await panel.decide({ params: { token: 't2' }, body: { applicationId: 100, criterionId: 'e1e1e1', outcome: 'Met', reason: 'Agreed at the meeting' } }, res);
    expect(res.status).toHaveBeenCalledWith(403);
  });

  test('the chair rules on a disputed item', async () => {
    prisma.shortlistMember.findUnique.mockResolvedValue({ ...MEMBERS[0], exercise: { ...member().exercise, ...RULING } });
    prisma.shortlistAssignment.findMany.mockResolvedValue(assignmentsFor({ 100: [[2, 3], [1, 3], [0, 3]] }));
    prisma.application.findMany.mockResolvedValue(appsFor([100]));
    const res = mockRes();
    await panel.decide({ params: { token: 't1' }, body: { applicationId: 100, criterionId: 'e1e1e1', outcome: 'Met', reason: 'Degree confirmed from transcript' } }, res);
    expect(prisma.shortlistDecision.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ outcome: 'Met', decidedByName: 'Chair Person' })
    }));
  });

  describe('when the chair stood down from an applicant', () => {
    const moderation = (overrides = {}) => ({ ...exercise({ ...RULING, ...overrides }), vacancy: { id: 3, jobRef: 'UCAA/1', title: 'ATC', positionsRequired: 1 } });
    beforeEach(() => {
      // Chair (1) conflicted on 100; members 2 and 3 split on the essential.
      prisma.shortlistAssignment.findMany.mockResolvedValue(assignmentsFor({ 100: [[2, 3], [2, 3], [0, 3]] })
        .map((a) => (a.memberId === 1 ? { ...a, conflictAt: new Date(), conflictReason: 'Relative', ratings: [] } : a)));
      prisma.application.findMany.mockResolvedValue(appsFor([100]));
    });
    const ruling = { applicationId: 100, criterionId: 'e1e1e1', outcome: 'Met', reason: 'Degree confirmed' };

    test('the chair cannot rule on them', async () => {
      prisma.shortlistMember.findUnique.mockResolvedValue({ ...MEMBERS[0], exercise: moderation() });
      const res = mockRes();
      await panel.decide({ params: { token: 't1' }, body: ruling }, res);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(prisma.shortlistDecision.upsert).not.toHaveBeenCalled();
    });

    test('the acting chair HR named sees the items and rules on them', async () => {
      const acting = { ...MEMBERS[2], submittedAt: new Date(), exercise: moderation({ actingChairs: [{ applicationId: 100, memberId: 3 }] }) };
      prisma.shortlistMember.findUnique.mockResolvedValue(acting);
      prisma.shortlistAssignment.findMany.mockResolvedValueOnce([
        { applicationId: 100, calibration: false, conflictAt: null, ratings: [], application: { id: 100, candidate: { fullName: 'Candidate 100' } } }
      ]);
      const viewRes = mockRes();
      await panel.view({ params: { token: 't3' } }, viewRes);
      expect(viewRes.json.mock.calls[0][0].disputes).toEqual([expect.objectContaining({ applicationId: 100, canRule: true })]);

      const res = mockRes();
      await panel.decide({ params: { token: 't3' }, body: ruling }, res);
      expect(prisma.shortlistDecision.upsert).toHaveBeenCalledWith(expect.objectContaining({
        create: expect.objectContaining({ decidedByName: 'Member Three', decidedByMemberId: 3 })
      }));
    });
  });

  test('a document opens only if it belongs to one of the member\'s applicants', async () => {
    prisma.shortlistAssignment.findFirst.mockResolvedValue(null);
    const res = mockRes();
    await panel.file({ params: { token: 't2', filename: 'abc.pdf' } }, res);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.sendFile).not.toHaveBeenCalled();
  });

  test('a link stops working once the exercise closes', async () => {
    prisma.shortlistMember.findUnique.mockResolvedValue(member({ exercise: { ...member().exercise, status: 'Closed' } }));
    const res = mockRes();
    await panel.view({ params: { token: 't2' } }, res);
    expect(res.status).toHaveBeenCalledWith(410);
  });
});

describe('UAT, 3 Dec 2026: what members see, the secretary and the deadlines', () => {
  const moderation = (overrides = {}) => ({ ...exercise({ status: 'Moderation', ...overrides }), vacancy: { id: 3, jobRef: 'UCAA/1', title: 'ATC', positionsRequired: 1 } });
  const ownList = [{ applicationId: 100, calibration: false, conflictAt: null, ratings: [], application: { id: 100, candidate: { fullName: 'Candidate 100' } } }];
  beforeEach(() => {
    // Applicant 100 disputed: Met, Partly, Not met.
    prisma.shortlistAssignment.findMany.mockResolvedValue(assignmentsFor({ 100: [[2, 3], [1, 3], [0, 3]] }));
    prisma.application.findMany.mockResolvedValue(appsFor([100]));
  });

  test('every member follows the moderation, with each rating, but only the chair rules', async () => {
    prisma.shortlistMember.findUnique.mockResolvedValue({ ...MEMBERS[1], exercise: moderation() });
    prisma.shortlistAssignment.findMany.mockResolvedValueOnce(ownList);
    const res = mockRes();
    await panel.view({ params: { token: 't2' } }, res);
    const [dispute] = res.json.mock.calls[0][0].disputes;
    expect(dispute).toMatchObject({ applicationId: 100, canRule: false, role: 'member' });
    expect(dispute.items[0].ratings.map((r) => r.name)).toEqual(['Chair Person', 'Member Two', 'Member Three']);
  });

  test('a member who stood down from an applicant does not see its moderation', async () => {
    prisma.shortlistAssignment.findMany.mockResolvedValue(assignmentsFor({ 100: [[2, 3], [1, 3], [0, 3]] })
      .map((a) => (a.memberId === 2 ? { ...a, conflictAt: new Date(), ratings: [] } : a)));
    prisma.shortlistMember.findUnique.mockResolvedValue({ ...MEMBERS[1], exercise: moderation() });
    prisma.shortlistAssignment.findMany.mockResolvedValueOnce(ownList);
    const res = mockRes();
    await panel.view({ params: { token: 't2' } }, res);
    expect(res.json.mock.calls[0][0].disputes).toEqual([]);
  });

  test('the advert, as advertised - no requisition, no headcount', async () => {
    prisma.shortlistMember.findUnique.mockResolvedValue({ ...MEMBERS[1], exercise: moderation() });
    prisma.vacancy.findUnique.mockResolvedValue({ ...VACANCY, jobPurpose: '<p>Purpose</p>', requisitionDocumentUrl: 'requisition-x.pdf', position: { headcount: 4 }, department: { name: 'ATS' } });
    const res = mockRes();
    await panel.advert({ params: { token: 't2' } }, res);
    const body = res.json.mock.calls[0][0];
    expect(body).toMatchObject({ jobPurpose: '<p>Purpose</p>', department: { name: 'ATS' } });
    expect(body.requisitionDocumentUrl).toBeUndefined();
    expect(body.position).toBeUndefined();
  });

  test('the members see both deadlines', async () => {
    const ratingDeadline = new Date('2026-12-10T14:00:00Z');
    const moderationDeadline = new Date('2026-12-12T14:00:00Z');
    prisma.shortlistMember.findUnique.mockResolvedValue({ ...MEMBERS[1], isSecretary: true, exercise: moderation({ ratingDeadline, moderationDeadline }) });
    prisma.shortlistAssignment.findMany.mockResolvedValueOnce(ownList);
    const res = mockRes();
    await panel.view({ params: { token: 't2' } }, res);
    expect(res.json.mock.calls[0][0]).toMatchObject({ ratingDeadline, moderationDeadline, isSecretary: true });
  });

  test('the joint review deadline comes after the rating deadline', async () => {
    prisma.shortlistExercise.findUnique.mockResolvedValue(exercise({ ratingDeadline: new Date('2026-12-10T14:00:00Z') }));
    const res = mockRes();
    await hr.update({ user: { id: 50, role: 'Senior_HR_Officer' }, params, body: { moderationDeadline: '2026-12-09T14:00:00Z' } }, res);
    expect(res.status).toHaveBeenCalledWith(400);

    const ok = mockRes();
    await hr.update({ user: { id: 50, role: 'Senior_HR_Officer' }, params, body: { moderationDeadline: '2026-12-12T14:00:00Z' } }, ok);
    expect(prisma.shortlistExercise.update).toHaveBeenCalledWith(expect.objectContaining({ data: { moderationDeadline: new Date('2026-12-12T14:00:00Z') } }));
  });

  describe('the secretary', () => {
    const hro = { id: 50, role: 'Senior_HR_Officer' };
    const call = async (memberId, body) => {
      const res = mockRes();
      await hr.updateMember({ user: hro, params: { ...params, memberId: String(memberId) }, body, method: 'PATCH', originalUrl: '/x' }, res);
      return res;
    };

    test('is named like the chair - one at a time, audited', async () => {
      await call(2, { isSecretary: true });
      expect(prisma.shortlistMember.updateMany).toHaveBeenCalledWith({ where: { exerciseId: 7, isSecretary: true, replacedAt: null }, data: { isSecretary: false } });
      expect(prisma.shortlistMember.update).toHaveBeenCalledWith({ where: { id: 2 }, data: { isSecretary: true } });
      expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'Shortlisting committee secretary named' }) });
    });

    test('is never the chair', async () => {
      const res = await call(1, { isSecretary: true });
      expect(res.status).toHaveBeenCalledWith(422);
      expect(prisma.shortlistMember.update).not.toHaveBeenCalled();
    });
  });

  test('the submitter is told another Director decides, instead of being offered Approve', async () => {
    prisma.shortlistExercise.findUnique.mockResolvedValue(exercise({ nominationStatus: 'Submitted', nominationSubmittedById: 60 }));
    prisma.staffUser.findMany.mockResolvedValue([]);
    const mine = mockRes();
    await hr.get({ user: { id: 60, role: 'Director' }, params }, mine);
    expect(mine.json.mock.calls[0][0].exercise.nominationSubmittedByYou).toBe(true);
    const theirs = mockRes();
    await hr.get({ user: { id: 61, role: 'Director' }, params }, theirs);
    expect(theirs.json.mock.calls[0][0].exercise.nominationSubmittedByYou).toBe(false);
  });
});

describe('scoring 2 at the joint review', () => {
  const moderation = (overrides = {}) => ({ ...exercise({ status: 'Moderation', scoring: 2, ...overrides }), vacancy: { id: 3, jobRef: 'UCAA/1', title: 'ATC', positionsRequired: 1 } });
  const asMember = (i, overrides) => prisma.shortlistMember.findUnique.mockResolvedValue({ ...MEMBERS[i], exercise: moderation(overrides) });
  const revise = async (body, token = 't3') => {
    const res = mockRes();
    await panel.revise({ params: { token, applicationId: '100' }, body }, res);
    return res;
  };
  beforeEach(() => {
    // Applicant 100: the chair and Member Two say Met, Member Three Not met.
    prisma.shortlistAssignment.findMany.mockResolvedValue(assignmentsFor({ 100: [[2, 3], [2, 3], [0, 3]] }));
    prisma.application.findMany.mockResolvedValue(appsFor([100]));
    prisma.shortlistAssignment.findUnique.mockResolvedValue({ id: 1002, memberId: 3, applicationId: 100, conflictAt: null, ratings: [] });
    prisma.shortlistRatingChange.findMany.mockResolvedValue([]);
  });

  test('a member changes their own vote on a disputed item, with a reason, and the change is kept', async () => {
    asMember(2);
    expect((await revise({ criterionId: 'e1e1e1', value: 2, reason: 'short' })).status).toHaveBeenCalledWith(400);

    const res = await revise({ criterionId: 'e1e1e1', value: 2, reason: 'The transcript shows the degree after all' });
    expect(res.status).not.toHaveBeenCalled();
    expect(prisma.shortlistRating.update).toHaveBeenCalledWith({ where: { assignmentId_criterionId: { assignmentId: 1002, criterionId: 'e1e1e1' } }, data: { value: 2 } });
    expect(prisma.shortlistRatingChange.create).toHaveBeenCalledWith({ data: {
      assignmentId: 1002, criterionId: 'e1e1e1', fromValue: 0, toValue: 2, reason: 'The transcript shows the degree after all', memberName: 'Member Three'
    } });
  });

  test('not once the chair has ruled, and not in an exercise scored the old way', async () => {
    asMember(2, { decisions: [{ applicationId: 100, criterionId: 'e1e1e1', outcome: 'Met', reason: 'x', decidedByName: 'Chair Person' }] });
    expect((await revise({ criterionId: 'e1e1e1', value: 2, reason: 'The transcript shows the degree after all' })).status).toHaveBeenCalledWith(422);
    asMember(2, { scoring: 1 });
    expect((await revise({ criterionId: 'e1e1e1', value: 2, reason: 'The transcript shows the degree after all' })).status).toHaveBeenCalledWith(422);
    expect(prisma.shortlistRating.update).not.toHaveBeenCalled();
  });

  test('an item the members agreed on stays listed, with its history', async () => {
    prisma.shortlistAssignment.findMany.mockResolvedValue(assignmentsFor({ 100: [[2, 3], [2, 3], [2, 3]] }));
    prisma.shortlistRatingChange.findMany.mockResolvedValue([{
      assignmentId: 1002, criterionId: 'e1e1e1', fromValue: 0, toValue: 2, reason: 'Transcript checked', memberName: 'Member Three',
      changedAt: new Date('2026-12-08T09:00:00Z'), assignment: { applicationId: 100, memberId: 3 }
    }]);
    asMember(1);
    prisma.shortlistAssignment.findMany.mockResolvedValueOnce([{ applicationId: 100, calibration: false, conflictAt: null, ratings: [], application: { id: 100, candidate: { fullName: 'Candidate 100' } } }]);
    const res = mockRes();
    await panel.view({ params: { token: 't2' } }, res);
    const [item] = res.json.mock.calls[0][0].disputes[0].items;
    expect(item).toMatchObject({ agreed: 'Met', canRevise: false, history: [expect.objectContaining({ name: 'Member Three', from: 0, to: 2 })] });
  });

  test('every member sees the committee\'s scores, with each member\'s ratings', async () => {
    asMember(1);
    const res = mockRes();
    await panel.scores({ params: { token: 't2' } }, res);
    const body = res.json.mock.calls[0][0];
    expect(body.passMark).toBe(70);
    expect(body.points).toEqual({ e1e1e1: 70, d1d1d1: 30 });
    expect(body.applicants[0]).toMatchObject({ applicationId: 100, band: 'Disputed', essentialPoints: 0, desirablePoints: 18 });
    expect(body.applicants[0].raters.map((r) => r.ratings.e1e1e1)).toEqual([2, 2, 0]);
  });

  test('ratings are on the new scales: Met / Not met, and 0 to 5', async () => {
    prisma.shortlistMember.findUnique.mockResolvedValue({ ...MEMBERS[1], submittedAt: null, exercise: { ...exercise({ status: 'Rating', scoring: 2 }), vacancy: VACANCY } });
    prisma.shortlistAssignment.findUnique.mockResolvedValue({ id: 55, memberId: 2, applicationId: 100, conflictAt: null, ratings: [] });
    let res = mockRes();
    await panel.saveRatings({ params: { token: 't2', applicationId: '100' }, body: { ratings: [{ criterionId: 'e1e1e1', value: 1 }] } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].error).toMatch(/Met or Not met/);
    res = mockRes();
    await panel.saveRatings({ params: { token: 't2', applicationId: '100' }, body: { ratings: [{ criterionId: 'd1d1d1', value: 0 }] } }, res);
    expect(prisma.shortlistRating.upsert).toHaveBeenCalledTimes(1);
  });

  describe('16 Dec 2026: a discussion, then the chair\'s rulings', () => {
    const rule = async (token = 't1') => {
      const res = mockRes();
      await panel.decide({ params: { token }, body: { applicationId: 100, criterionId: 'e1e1e1', outcome: 'Met', reason: 'Degree confirmed from transcript' } }, res);
      return res;
    };
    const call = async (fn, token = 't1', body = {}) => {
      const res = mockRes();
      await panel[fn]({ params: { token }, body }, res);
      return res;
    };

    test('nobody rules while the discussion is open', async () => {
      asMember(0);
      const res = await rule();
      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json.mock.calls[0][0].code).toBe('DISCUSSION_OPEN');
      expect(prisma.shortlistDecision.upsert).not.toHaveBeenCalled();
    });

    test('the chair sees what is waiting: their own vote to review and the discussion to end', async () => {
      asMember(0);
      prisma.shortlistAssignment.findMany.mockResolvedValueOnce([{ applicationId: 100, calibration: false, conflictAt: null, ratings: [], application: { id: 100, candidate: { fullName: 'Candidate 100' } } }]);
      const res = await call('view');
      const body = res.json.mock.calls[0][0];
      expect(body.review).toMatchObject({ phase: 'discussion', stillSplit: 1, canEndDiscussion: true, canReopenDiscussion: false });
      expect(body.pending.map((p) => p.key)).toEqual(['review', 'endDiscussion']);
      // The chair is not told to wait for the chair.
      expect(body.pending[0].text).toMatch(/before you end the discussion/);
      expect(body.disputes[0].items[0]).toMatchObject({ canRevise: true });
    });

    test('only the chair ends the discussion; every other member is emailed; votes then stay as they are', async () => {
      asMember(1);
      expect((await call('endDiscussion', 't2')).status).toHaveBeenCalledWith(403);
      asMember(0);
      const res = await call('endDiscussion');
      expect(res.status).not.toHaveBeenCalled();
      expect(prisma.shortlistExercise.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: 7, status: 'Moderation', rulingStartedAt: null }, data: expect.objectContaining({ rulingStartedBy: 'Chair Person' })
      }));
      expect(sendMail.mock.calls.map(([m]) => m.to).sort()).toEqual(['three@example.test', 'two@example.test']);
      expect(sendMail.mock.calls[0][0].html).toMatch(/ended the committee's discussion/);

      asMember(2, { rulingStartedAt: new Date() });
      const late = await revise({ criterionId: 'e1e1e1', value: 2, reason: 'The transcript shows the degree after all' });
      expect(late.status).toHaveBeenCalledWith(409);
      expect(late.json.mock.calls[0][0].code).toBe('DISCUSSION_ENDED');
    });

    test('after the discussion the chair rules once; a second ruling needs the first withdrawn', async () => {
      asMember(0, { rulingStartedAt: new Date() });
      expect((await rule()).status).not.toHaveBeenCalled();
      expect(prisma.shortlistDecision.upsert).toHaveBeenCalled();
      asMember(0, { rulingStartedAt: new Date(), decisions: [{ id: 9, applicationId: 100, criterionId: 'e1e1e1', outcome: 'Met', reason: 'x', decidedByName: 'Chair Person' }] });
      const again = await rule();
      expect(again.status).toHaveBeenCalledWith(409);
      expect(again.json.mock.calls[0][0].code).toBe('ALREADY_RULED');
    });

    test('withdrawing a ruling keeps it on record, splits the item again and reopens the discussion for everyone', async () => {
      const decision = { id: 9, applicationId: 100, criterionId: 'e1e1e1', outcome: 'Met', reason: 'Degree confirmed', decidedByName: 'Chair Person', decidedAt: new Date('2026-12-16T07:00:00Z') };
      asMember(0, { rulingStartedAt: new Date(), decisions: [decision] });
      expect((await call('withdrawRuling', 't1', { applicationId: 100, criterionId: 'e1e1e1', reason: 'short' })).status).toHaveBeenCalledWith(400);
      asMember(1, { rulingStartedAt: new Date(), decisions: [decision] });
      expect((await call('withdrawRuling', 't2', { applicationId: 100, criterionId: 'e1e1e1', reason: 'Ruled on the wrong criterion' })).status).toHaveBeenCalledWith(403);

      prisma.shortlistDecision.deleteMany.mockResolvedValue({ count: 1 });
      asMember(0, { rulingStartedAt: new Date(), decisions: [decision] });
      const res = await call('withdrawRuling', 't1', { applicationId: 100, criterionId: 'e1e1e1', reason: 'Ruled on the wrong criterion.' });
      expect(res.status).not.toHaveBeenCalled();
      expect(prisma.shortlistDecision.deleteMany).toHaveBeenCalledWith({ where: { id: 9 } });
      expect(prisma.shortlistExercise.update).toHaveBeenCalledWith({
        where: { id: 7 },
        data: expect.objectContaining({
          rulingStartedAt: null,
          withdrawnRulings: [expect.objectContaining({ outcome: 'Met', by: 'Chair Person', withdrawnBy: 'Chair Person', withdrawnReason: 'Ruled on the wrong criterion.' })]
        })
      });
      expect(sendMail.mock.calls.map(([m]) => m.to).sort()).toEqual(['three@example.test', 'two@example.test']);
      expect(sendMail.mock.calls[0][0].html).toMatch(/open again.*withdrew the ruling/s);
      // A reason ending in a full stop doesn't get a second one.
      expect(sendMail.mock.calls[0][0].html).toMatch(/wrong criterion\. You can change/);
      expect(sendMail.mock.calls[0][0].html).not.toMatch(/criterion\.\./);
    });

    test('a vote changed at the review is shown with the reason for the change, not the comment on the vote it replaced', async () => {
      const votes = assignmentsFor({ 100: [[2, 3], [2, 3], [2, 3]] });
      votes[2].ratings[0].comment = 'No relevant degree on file';
      prisma.shortlistAssignment.findMany.mockResolvedValue(votes);
      prisma.shortlistRatingChange.findMany.mockResolvedValue([{
        assignmentId: 1002, criterionId: 'e1e1e1', fromValue: 0, toValue: 2, reason: 'Transcript checked', memberName: 'Member Three',
        changedAt: new Date('2026-12-16T09:00:00Z'), assignment: { applicationId: 100, memberId: 3 }
      }]);
      asMember(1);
      prisma.shortlistAssignment.findMany.mockResolvedValueOnce([{ applicationId: 100, calibration: false, conflictAt: null, ratings: [], application: { id: 100, candidate: { fullName: 'Candidate 100' } } }]);
      const res = await call('view', 't2');
      const [item] = res.json.mock.calls[0][0].disputes[0].items;
      expect(item.ratings.find((r) => r.name === 'Member Three')).toEqual({ name: 'Member Three', value: 2, comment: 'Transcript checked' });
    });

    test('a member with nothing to change is told nothing is waiting; the secretary is told to close once all is settled', async () => {
      prisma.shortlistAssignment.findMany.mockResolvedValue(assignmentsFor({ 100: [[2, 3], [2, 3], [2, 3]] }));
      asMember(1);
      prisma.shortlistAssignment.findMany.mockResolvedValueOnce([]);
      const res = await call('view', 't2');
      expect(res.json.mock.calls[0][0].pending).toEqual([]);
      const secretary = { id: 4, name: 'Sec Retary', email: 'sec@example.test', isChair: false, isSecretary: true, token: 't4', submittedAt: null };
      prisma.shortlistMember.findUnique.mockResolvedValue({ ...secretary, exercise: { ...moderation(), members: [...MEMBERS, secretary] } });
      prisma.shortlistAssignment.findMany.mockResolvedValueOnce([]);
      const sec = await call('view', 't4');
      expect(sec.json.mock.calls[0][0].pending.map((p) => p.key)).toEqual(['close']);
    });
  });
});

describe('UAT, 14 Dec 2026: the secretary prepares the sheet, the chair opens and moves the exercise on', () => {
  const SECRETARY = { id: 4, name: 'Sec Four', email: 'four@example.test', isChair: false, isSecretary: true, token: 't4', submittedAt: null };
  const WITH_SECRETARY = [...MEMBERS, SECRETARY];
  const VAC = { id: 3, jobRef: 'UCAA/1', title: 'ATC', positionsRequired: 1 };
  const asMember = (m, ex) => ({ ...m, exercise: { ...ex, vacancy: VAC } });
  const linkCall = async (fn, m, ex, req = {}) => {
    prisma.shortlistMember.findUnique.mockResolvedValue(asMember(m, ex));
    const res = mockRes();
    await fn({ method: 'POST', params: { token: m.token }, body: {}, ...req }, res);
    return res;
  };

  test('before rating, only the chair\'s and secretary\'s links work - once the DHRA has approved the committee', async () => {
    const setup = exercise({ members: WITH_SECRETARY, nominationStatus: 'Approved' });
    prisma.vacancy.findUnique.mockResolvedValue({ ...VAC, deadline: new Date(Date.now() - 86400000) });
    let res = await linkCall(panel.view, MEMBERS[1], setup);
    expect(res.status).toHaveBeenCalledWith(410);
    res = await linkCall(panel.view, SECRETARY, exercise({ members: WITH_SECRETARY, nominationStatus: 'Submitted' }));
    expect(res.status).toHaveBeenCalledWith(410);
    res = await linkCall(panel.view, SECRETARY, setup);
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json.mock.calls[0][0].setup).toEqual(expect.objectContaining({ canEditSheet: true, canOpen: false, openProblems: ['Lock the assessment sheet first.'] }));
    res = await linkCall(panel.view, MEMBERS[0], setup);
    expect(res.json.mock.calls[0][0].setup).toEqual(expect.objectContaining({ canEditSheet: false, canOpen: true }));
  });

  test('the secretary edits and locks the sheet; locked, it can\'t be changed - by HR either - until unlocked', async () => {
    const setup = exercise({ members: WITH_SECRETARY, nominationStatus: 'Approved' });
    prisma.vacancy.findUnique.mockResolvedValue(VAC);
    let res = await linkCall(panel.updateSheet, MEMBERS[0], setup, { body: { calibrationCount: 5 } });
    expect(res.status).toHaveBeenCalledWith(403);
    res = await linkCall(panel.updateSheet, SECRETARY, setup, { body: { calibrationCount: 5 } });
    expect(prisma.shortlistExercise.update).toHaveBeenCalledWith({ where: { id: 7 }, data: { calibrationCount: 5 } });
    prisma.shortlistExercise.updateMany.mockResolvedValue({ count: 1 });
    res = await linkCall(panel.lockSheet, SECRETARY, setup);
    expect(prisma.shortlistExercise.updateMany).toHaveBeenCalledWith({
      where: { id: 7, status: 'Setup', sheetLockedAt: null }, data: { sheetLockedAt: expect.any(Date), sheetLockedBy: 'Sec Four (secretary)' }
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'Assessment sheet locked by Sec Four (secretary)' }) });

    const locked = exercise({ members: WITH_SECRETARY, nominationStatus: 'Approved', sheetLockedAt: new Date(), sheetLockedBy: 'Sec Four (secretary)' });
    res = await linkCall(panel.updateSheet, SECRETARY, locked, { body: { calibrationCount: 6 } });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'SHEET_LOCKED' }));
    prisma.shortlistExercise.findUnique.mockResolvedValue(locked);
    res = mockRes();
    await hr.update({ ...staff, params, body: { calibrationCount: 6 } }, res);
    expect(res.status).toHaveBeenCalledWith(409);
  });

  test('with no secretary the chair prepares the sheet', async () => {
    prisma.vacancy.findUnique.mockResolvedValue(VAC);
    const res = await linkCall(panel.view, MEMBERS[0], exercise({ nominationStatus: 'Approved' }));
    expect(res.json.mock.calls[0][0].setup).toEqual(expect.objectContaining({ canEditSheet: true, canOpen: true }));
  });

  test('rating opens only once the sheet is locked; the chair opens it from their link, a member can\'t', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ ...VAC, deadline: new Date(Date.now() - 86400000) });
    prisma.application.findMany.mockResolvedValue([{ id: 100 }, { id: 101 }]);
    const unlocked = exercise({ members: WITH_SECRETARY, nominationStatus: 'Approved' });
    prisma.shortlistExercise.findUnique.mockResolvedValue(unlocked);
    let res = mockRes();
    await hr.openRating({ ...staff, params, body: {} }, res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'SHEET_NOT_LOCKED' }));

    const locked = exercise({ members: WITH_SECRETARY, nominationStatus: 'Approved', sheetLockedAt: new Date() });
    res = await linkCall(panel.openRating, SECRETARY, locked);
    expect(res.status).toHaveBeenCalledWith(403);
    prisma.shortlistExercise.updateMany.mockResolvedValue({ count: 1 });
    res = await linkCall(panel.openRating, MEMBERS[0], locked);
    expect(res.status).not.toHaveBeenCalled();
    expect(prisma.shortlistExercise.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'Rating', ratingOpenedById: null }) }));
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'Shortlisting committee rating opened by Chair Person (chair)' }) });
  });

  test('the chair starts the joint review from their link, but never over members who haven\'t submitted', async () => {
    const rating = exercise({ status: 'Rating', members: [MEMBERS[0], { ...MEMBERS[1], submittedAt: null }, MEMBERS[2]] });
    prisma.shortlistAssignment.findMany.mockResolvedValue(MEMBERS.map((m) => ({ memberId: m.id, applicationId: 1 })));
    let res = await linkCall(panel.startModeration, MEMBERS[2], rating);
    expect(res.status).toHaveBeenCalledWith(403);
    res = await linkCall(panel.startModeration, MEMBERS[0], rating, { body: { force: true } });
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'MEMBERS_NOT_SUBMITTED', error: expect.stringMatching(/ask HR to close rating/) }));
    expect(prisma.shortlistExercise.updateMany).not.toHaveBeenCalled();
  });

  test('the DHRA\'s approval sends the chair and the secretary their links', async () => {
    const { sendMail } = require('../src/utils/mailer');
    prisma.shortlistExercise.findUnique.mockResolvedValue(exercise({ members: WITH_SECRETARY, nominationStatus: 'Submitted', nominationSubmittedById: 50 }));
    prisma.shortlistExercise.updateMany.mockResolvedValue({ count: 1 });
    prisma.vacancy.findUnique.mockResolvedValue(VAC);
    await hr.approveNomination({ user: { id: 60, role: 'Director' }, params, body: {} }, mockRes());
    const to = sendMail.mock.calls.map((c) => c[0].to);
    expect(to).toEqual(expect.arrayContaining(['chair@example.test', 'four@example.test']));
    expect(to).not.toContain('two@example.test');
    expect(sendMail.mock.calls.find((c) => c[0].to === 'four@example.test')[0].html).toMatch(/lock it/);
  });
});
