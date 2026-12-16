jest.mock('../src/config/db', () => require('./__mocks__/db'));
jest.mock('../src/utils/mailer', () => ({ sendMail: jest.fn().mockResolvedValue({ messageId: 'x' }) }));
jest.mock('../src/realtime/dashboardSocket', () => ({ broadcastDashboardEvent: jest.fn() }));
jest.mock('../src/services/approvalNotificationService', () => ({ notifyApprovers: jest.fn().mockResolvedValue([]) }));
jest.mock('../src/services/notificationService', () => ({ notify: jest.fn().mockResolvedValue() }));
jest.mock('../src/services/conflictOfInterestService', () => ({ applicantAmong: jest.fn().mockResolvedValue(null) }));

const prisma = require('../src/config/db');
const { sendMail } = require('../src/utils/mailer');
const { notifyApprovers } = require('../src/services/approvalNotificationService');
const { notify } = require('../src/services/notificationService');
const conflictOfInterest = require('../src/services/conflictOfInterestService');
const handovers = require('../src/services/seatHandoverService');
const controller = require('../src/controllers/seatHandoverController');
const { seatHolders, seatWork, splitSeats } = require('../src/utils/seats');

// Handing over a place on a committee, interview panel or a stage's
// assessors (17 Dec 2026): asked on the member's link or by HR, approved by
// a Principal HR Officer+, submitted work kept under the member who gave it.

function mockRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

const vacancy = { id: 3, jobRef: 'UCAA/ADV/EXT/001/2026', title: 'Accountant' };
const member = (extra = {}) => ({
  id: 11, exerciseId: 7, name: 'Ann Rater', email: 'ann@caa.co.ug', isChair: false, isSecretary: false,
  submittedAt: null, replacedAt: null, replacedById: null, replacesId: null, token: 't11', ...extra
});
const exercise = (extra = {}) => ({
  id: 7, vacancyId: 3, status: 'Rating', nominationStatus: 'Approved', actingChairs: [], vacancy,
  members: [member(), member({ id: 12, name: 'Ben Chair', email: 'ben@caa.co.ug', isChair: true })], ...extra
});
const pending = (extra = {}) => ({
  id: 40, vacancyId: 3, kind: 'Shortlisting', sourceId: 7, fromId: 11, fromName: 'Ann Rater', toId: null,
  name: 'Cara New', email: 'cara@caa.co.ug', title: null, externalReason: null, reason: 'Ann is on sick leave',
  requestedVia: 'Link', requestedById: null, status: 'Pending', ...extra
});
const phro = { user: { id: 50, name: 'Pat Principal', role: 'Principal_HR_Officer', type: 'staff' } };

beforeEach(() => {
  jest.clearAllMocks();
  process.env.INTERNAL_EMAIL_DOMAIN = 'caa.co.ug';
  conflictOfInterest.applicantAmong.mockResolvedValue(null);
  prisma.shortlistMember.findUnique.mockResolvedValue(member());
  prisma.shortlistExercise.findUnique.mockResolvedValue(exercise());
  prisma.seatHandover.findFirst.mockResolvedValue(null);
  prisma.seatHandover.create.mockImplementation(({ data }) => Promise.resolve({ id: 40, status: 'Pending', ...data }));
  prisma.seatHandover.updateMany.mockResolvedValue({ count: 1 });
  prisma.shortlistMember.create.mockImplementation(({ data }) => Promise.resolve({ id: 13, ...data }));
  prisma.shortlistMember.updateMany.mockResolvedValue({ count: 1 });
  prisma.interviewPanelist.create.mockImplementation(({ data }) => Promise.resolve({ id: 23, ...data }));
  prisma.interviewPanelist.updateMany.mockResolvedValue({ count: 1 });
  prisma.selectionStageAssessor.create.mockImplementation(({ data }) => Promise.resolve({ id: 33, ...data }));
  prisma.selectionStageAssessor.updateMany.mockResolvedValue({ count: 1 });
});

describe('asking for a handover', () => {
  const ask = (input = {}) => handovers.request('Shortlisting', 11, {
    name: 'cara new', email: 'Cara@caa.co.ug', reason: 'Ann is on sick leave', ...input
  }, { via: 'Link' });

  test('the member asks on their link: kept pending, the approvers told, audited', async () => {
    await ask();
    expect(prisma.seatHandover.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      vacancyId: 3, kind: 'Shortlisting', sourceId: 7, fromId: 11, fromName: 'Ann Rater', name: 'Cara New', email: 'cara@caa.co.ug',
      requestedVia: 'Link', requestedById: null
    }) });
    expect(notifyApprovers).toHaveBeenCalledWith('seatHandover', expect.objectContaining({ taskId: 40, vacancyId: 3, excludeIds: [] }));
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ entityType: 'Vacancy', entityId: 3, action: expect.stringMatching(/^Handover asked: Ann Rater/) }) });
    // Nothing moves until it is approved.
    expect(prisma.shortlistMember.create).not.toHaveBeenCalled();
  });

  test.each([
    ['a short reason', { reason: 'ill' }, 'REASON_REQUIRED'],
    ['no name', { name: ' ' }, 'NAME_REQUIRED'],
    ['a bad email', { email: 'cara' }, 'INVALID_EMAIL'],
    ['someone already on it', { email: 'ben@caa.co.ug' }, 'ALREADY_A_MEMBER'],
    ['someone from outside UCAA with no reason', { email: 'cara@gmail.com' }, 'EXTERNAL_REASON_REQUIRED']
  ])('refuses %s', async (_label, input, code) => {
    await expect(ask(input)).rejects.toMatchObject({ code });
    expect(prisma.seatHandover.create).not.toHaveBeenCalled();
  });

  test('refuses an applicant for the vacancy', async () => {
    conflictOfInterest.applicantAmong.mockResolvedValueOnce({ email: 'cara@caa.co.ug' });
    await expect(ask()).rejects.toMatchObject({ code: 'SUBSTITUTE_IS_APPLICANT' });
  });

  test('someone from outside UCAA with the reason is accepted', async () => {
    await ask({ email: 'cara@gmail.com', externalReason: 'A chartered accountant from ICPAU' });
    expect(prisma.seatHandover.create).toHaveBeenCalledWith({ data: expect.objectContaining({ externalReason: 'A chartered accountant from ICPAU' }) });
  });

  test('one request at a time for a seat', async () => {
    prisma.seatHandover.findFirst.mockResolvedValueOnce(pending());
    await expect(ask()).rejects.toMatchObject({ code: 'HANDOVER_PENDING', status: 409 });
  });

  test('only once the DHRA has approved the committee, and until it closes', async () => {
    prisma.shortlistExercise.findUnique.mockResolvedValueOnce(exercise({ nominationStatus: 'Submitted' }));
    await expect(ask()).rejects.toMatchObject({ code: 'EXERCISE_NOT_OPEN' });
    prisma.shortlistExercise.findUnique.mockResolvedValueOnce(exercise({ status: 'Closed' }));
    await expect(ask()).rejects.toMatchObject({ code: 'EXERCISE_NOT_OPEN' });
  });

  test('a stage takes handovers only while its results are being recorded', async () => {
    prisma.selectionStageAssessor.findUnique.mockResolvedValue({ id: 31, stageId: 9, name: 'Dan Assessor', email: 'dan@caa.co.ug', replacedAt: null });
    prisma.selectionStage.findUnique.mockResolvedValueOnce({ id: 9, vacancyId: 3, name: 'Written test', recordedBy: 'Panel', status: 'Setup', assessors: [], vacancy });
    await expect(handovers.request('Stage', 31, { name: 'Cara New', email: 'cara@caa.co.ug', reason: 'Dan is travelling' }, { via: 'Link' }))
      .rejects.toMatchObject({ code: 'EXERCISE_NOT_OPEN' });
  });

  test('HR: approving at once needs a Principal HR Officer or above', async () => {
    const res = mockRes();
    await controller.create({ user: { id: 60, role: 'Senior_HR_Officer', type: 'staff' }, body: { kind: 'Shortlisting', seatId: 11, approveNow: true } }, res);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'HANDOVER_NEEDS_PHRO' }));
  });

  test('HR: a PHRO approving at once hands the seat over in one go', async () => {
    prisma.seatHandover.findUnique.mockResolvedValueOnce(pending({ requestedVia: 'HR', requestedById: 50 }));
    const res = mockRes();
    await controller.create({ ...phro, body: { kind: 'Shortlisting', seatId: 11, name: 'Cara New', email: 'cara@caa.co.ug', reason: 'Ann is on sick leave', approveNow: true } }, res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: 'Cara New has taken over the place.' }));
    expect(notifyApprovers).not.toHaveBeenCalled();
    expect(prisma.shortlistMember.create).toHaveBeenCalled();
  });
});

describe('approving', () => {
  test('a committee member who had not submitted: their applicants go to the substitute, drafts cleared', async () => {
    prisma.seatHandover.findUnique.mockResolvedValueOnce(pending());
    prisma.shortlistExercise.findUnique.mockResolvedValue(exercise({ actingChairs: [{ applicationId: 90, memberId: 11 }] }));
    const result = await handovers.decide(40, 'approve', { req: phro });
    expect(prisma.shortlistMember.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      exerciseId: 7, name: 'Cara New', email: 'cara@caa.co.ug', replacesId: 11, isChair: false, isSecretary: false
    }) });
    expect(prisma.shortlistMember.create.mock.calls[0][0].data.submittedAt).toBeUndefined();
    expect(prisma.shortlistMember.updateMany).toHaveBeenCalledWith({ where: { id: 11, replacedAt: null }, data: { replacedAt: expect.any(Date), replacedById: 13 } });
    expect(prisma.shortlistRating.deleteMany).toHaveBeenCalledWith({ where: { assignment: { memberId: 11 } } });
    expect(prisma.shortlistAssignment.updateMany).toHaveBeenCalledWith({ where: { memberId: 11 }, data: { memberId: 13, conflictAt: null, conflictReason: null } });
    expect(prisma.shortlistExercise.update).toHaveBeenCalledWith({ where: { id: 7 }, data: { actingChairs: [{ applicationId: 90, memberId: 13 }] } });
    expect(prisma.seatHandover.updateMany).toHaveBeenCalledWith({ where: { id: 40, status: 'Pending' }, data: expect.objectContaining({ status: 'Approved', toId: 13, decidedById: 50 }) });
    expect(result.substitute.id).toBe(13);
    // The substitute gets their link, the member is thanked.
    const to = sendMail.mock.calls.map((c) => c[0].to);
    expect(to).toEqual(expect.arrayContaining(['cara@caa.co.ug', 'ann@caa.co.ug']));
    expect(sendMail.mock.calls.find((c) => c[0].to === 'cara@caa.co.ug')[0].html).toContain('/shortlist-panel/');
  });

  test('a committee member who had submitted: their ratings stand, the seat counts as submitted', async () => {
    const submittedAt = new Date('2026-12-16T09:00:00Z');
    prisma.seatHandover.findUnique.mockResolvedValueOnce(pending());
    prisma.shortlistExercise.findUnique.mockResolvedValue(exercise({ status: 'Moderation', members: [member({ submittedAt }), member({ id: 12, name: 'Ben Chair', email: 'ben@caa.co.ug', isChair: true })] }));
    await handovers.decide(40, 'approve', { req: phro });
    expect(prisma.shortlistMember.create).toHaveBeenCalledWith({ data: expect.objectContaining({ submittedAt }) });
    expect(prisma.shortlistAssignment.updateMany).not.toHaveBeenCalled();
    expect(prisma.shortlistRating.deleteMany).not.toHaveBeenCalled();
  });

  test('the chair\'s role goes with the seat', async () => {
    prisma.seatHandover.findUnique.mockResolvedValueOnce(pending({ fromId: 12, fromName: 'Ben Chair' }));
    await handovers.decide(40, 'approve', { req: phro });
    expect(prisma.shortlistMember.create).toHaveBeenCalledWith({ data: expect.objectContaining({ isChair: true, replacesId: 12 }) });
  });

  test('a panelist: marks only saved are dropped, submitted ones kept', async () => {
    prisma.seatHandover.findUnique.mockResolvedValueOnce(pending({ kind: 'Interview', sourceId: 8, fromId: 21, fromName: 'Pam Panel', title: 'Chief Accountant' }));
    prisma.interviewPanel.findUnique.mockResolvedValueOnce({
      id: 8, vacancyId: 3, status: 'Scoring', nominationStatus: 'Approved', vacancy,
      panelists: [{ id: 21, panelId: 8, name: 'Pam Panel', email: 'pam@caa.co.ug', isChair: false, isSecretary: true, replacedAt: null }]
    });
    await handovers.decide(40, 'approve', { req: phro });
    expect(prisma.interviewPanelist.create).toHaveBeenCalledWith({ data: expect.objectContaining({ panelId: 8, isSecretary: true, title: 'Chief Accountant', replacesId: 21 }) });
    expect(prisma.interviewScore.deleteMany).toHaveBeenCalledWith({ where: { panelistId: 21, submittedAt: null, conflictAt: null } });
  });

  test('an assessor: unsubmitted marks dropped', async () => {
    prisma.seatHandover.findUnique.mockResolvedValueOnce(pending({ kind: 'Stage', sourceId: 9, fromId: 31, fromName: 'Dan Assessor' }));
    prisma.selectionStage.findUnique.mockResolvedValueOnce({
      id: 9, vacancyId: 3, name: 'Written test', recordedBy: 'Panel', status: 'Recording', vacancy,
      assessors: [{ id: 31, stageId: 9, name: 'Dan Assessor', email: 'dan@caa.co.ug', replacedAt: null }]
    });
    await handovers.decide(40, 'approve', { req: phro });
    expect(prisma.selectionStageAssessor.create.mock.calls[0][0].data).toEqual(expect.objectContaining({ stageId: 9, replacesId: 31 }));
    expect(prisma.selectionStageAssessor.create.mock.calls[0][0].data.isChair).toBeUndefined();
    expect(prisma.selectionStageMark.deleteMany).toHaveBeenCalledWith({ where: { assessorId: 31, submittedAt: null } });
  });

  test('not by whoever asked for it, nor on their authority', async () => {
    prisma.seatHandover.findUnique.mockResolvedValue(pending({ requestedVia: 'HR', requestedById: 50 }));
    await expect(handovers.decide(40, 'approve', { req: phro })).rejects.toMatchObject({ code: 'SELF_APPROVAL', status: 403 });
    await expect(handovers.decide(40, 'approve', { req: { user: { id: 70 }, actingAsDelegateFor: 50 } })).rejects.toMatchObject({ code: 'SELF_APPROVAL' });
    expect(prisma.shortlistMember.create).not.toHaveBeenCalled();
  });

  test('a handover already dealt with', async () => {
    prisma.seatHandover.findUnique.mockResolvedValueOnce(pending({ status: 'Approved' }));
    await expect(handovers.decide(40, 'approve', { req: phro })).rejects.toMatchObject({ code: 'HANDOVER_DECIDED', status: 409 });
  });

  test('HR asking tells them when someone else approves', async () => {
    prisma.seatHandover.findUnique.mockResolvedValueOnce(pending({ requestedVia: 'HR', requestedById: 60 }));
    await handovers.decide(40, 'approve', { req: phro });
    expect(notify).toHaveBeenCalledWith(60, 'SeatHandoverDecided', 40, expect.stringContaining('approved'), { email: false });
  });

  test('approving needs a Principal HR Officer or above', async () => {
    prisma.delegation.findFirst.mockResolvedValue(null);
    const res = mockRes();
    await controller.approve({ user: { id: 60, role: 'Senior_HR_Officer', type: 'staff' }, params: { id: '40' }, method: 'PATCH', originalUrl: '/x' }, res);
    expect(res.status).toHaveBeenCalledWith(403);
  });
});

describe('refusing and withdrawing', () => {
  test('refusing needs a reason, and the member who asked is told', async () => {
    prisma.seatHandover.findUnique.mockResolvedValue(pending());
    await expect(handovers.decide(40, 'reject', { req: phro, reason: 'no' })).rejects.toMatchObject({ code: 'REASON_REQUIRED' });
    await handovers.decide(40, 'reject', { req: phro, reason: 'Ann is back on Monday' });
    expect(prisma.seatHandover.updateMany).toHaveBeenCalledWith({ where: { id: 40, status: 'Pending' }, data: expect.objectContaining({ status: 'Rejected', decisionReason: 'Ann is back on Monday' }) });
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: 'ann@caa.co.ug', html: expect.stringContaining('Ann is back on Monday') }));
    expect(prisma.shortlistMember.create).not.toHaveBeenCalled();
  });

  test('the member withdraws their own request on their link', async () => {
    prisma.seatHandover.findUnique.mockResolvedValue(pending());
    await handovers.withdraw(40, { seatId: 11 });
    expect(prisma.seatHandover.updateMany).toHaveBeenCalledWith({ where: { id: 40, status: 'Pending' }, data: expect.objectContaining({ status: 'Withdrawn' }) });
    await expect(handovers.withdraw(40, { seatId: 12 })).rejects.toMatchObject({ code: 'HANDOVER_NOT_FOUND' });
  });

  test('HR withdraws only a request they made', async () => {
    prisma.seatHandover.findUnique.mockResolvedValue(pending({ requestedVia: 'HR', requestedById: 60 }));
    await expect(handovers.withdraw(40, { req: phro })).rejects.toMatchObject({ code: 'NOT_YOUR_REQUEST' });
  });
});

describe('seats (utils/seats.js)', () => {
  const rows = [
    { id: 1, name: 'A', replacedAt: new Date(), replacedById: 3 },
    { id: 2, name: 'B' },
    { id: 3, name: 'C', replacedAt: new Date(), replacedById: 4 },
    { id: 4, name: 'D' }
  ];

  test('splits the active members from those who handed over', () => {
    const split = splitSeats({ members: rows }, 'members', 'formerMembers');
    expect(split.members.map((m) => m.id)).toEqual([2, 4]);
    expect(split.formerMembers.map((m) => m.id)).toEqual([1, 3]);
  });

  test('a former member\'s work belongs to whoever holds the seat now, along a chain', () => {
    const holders = seatHolders(rows.filter((r) => !r.replacedAt), rows.filter((r) => r.replacedAt));
    expect([...holders.entries()]).toEqual([[2, 2], [4, 4], [1, 4], [3, 4]]);
  });

  test('the work in a seat: one\'s own, else what was submitted before, marked inherited', () => {
    const scores = [{ panelistId: 1, seatId: 4, submitted: true }, { panelistId: 2, seatId: 2, submitted: false }];
    expect(seatWork(scores, 2, 'panelistId')).toEqual({ panelistId: 2, seatId: 2, submitted: false });
    expect(seatWork(scores, 4, 'panelistId')).toEqual({ panelistId: 1, seatId: 4, submitted: true, inherited: true });
    expect(seatWork(scores, 9, 'panelistId')).toBeNull();
  });
});
