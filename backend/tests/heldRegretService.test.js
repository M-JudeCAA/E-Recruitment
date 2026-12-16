jest.mock('../src/config/db', () => require('./__mocks__/db'));
jest.mock('../src/utils/mailer', () => ({ sendMail: jest.fn() }));
jest.mock('../src/services/candidateNotificationService', () => ({ notifyCandidate: jest.fn().mockResolvedValue(null) }));

const prisma = require('../src/config/db');
const { notifyCandidate } = require('../src/services/candidateNotificationService');
const heldRegrets = require('../src/services/heldRegretService');
const candidateController = require('../src/controllers/candidateController');

const VACANCY = { id: 3, title: 'Accountant', status: 'Open' };

beforeEach(() => {
  jest.clearAllMocks();
  prisma.auditLog.create.mockResolvedValue({});

});

describe('heldRegretService', () => {
  test('hold marks only applications not already held', async () => {
    prisma.application.updateMany.mockResolvedValue({ count: 2 });
    const now = new Date();
    expect(await heldRegrets.hold([1, 2, 2, null], prisma, now)).toBe(2);
    expect(prisma.application.updateMany).toHaveBeenCalledWith({ where: { id: { in: [1, 2] }, regretHeldAt: null }, data: { regretHeldAt: now } });
    expect(await heldRegrets.hold([])).toBe(0);
  });

  test('release sends each held thank-you once, says only that the application was not successful, and records why', async () => {
    prisma.application.findMany.mockResolvedValue([
      { id: 1, candidateId: 10, regretHeldAt: new Date() },
      { id: 2, candidateId: 20, regretHeldAt: new Date() }
    ]);
    // The second was sent by a closing at the same moment.
    prisma.application.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });

    expect(await heldRegrets.release(VACANCY, 'filled')).toBe(1);
    expect(notifyCandidate).toHaveBeenCalledTimes(1);
    expect(notifyCandidate).toHaveBeenCalledWith(10, 'ApplicationRejected', expect.stringMatching(/^Thank you for your interest in the position of Accountant/));
    expect(notifyCandidate.mock.calls[0][2]).not.toMatch(/EXCO|struck|pass mark|committee/i);
    const audited = JSON.stringify(prisma.auditLog.create.mock.calls);
    expect(audited).toContain('Regret sent (vacancy filled)');
  });

  test('release never throws', async () => {
    prisma.application.findMany.mockRejectedValue(new Error('db down'));
    jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await heldRegrets.release(VACANCY, 'hr')).toBe(0);
    console.error.mockRestore();
  });

  test('a rejection after the vacancy was filled is told at once', async () => {
    prisma.vacancy.findUnique.mockResolvedValue({ ...VACANCY, status: 'Filled' });
    prisma.application.findMany.mockResolvedValue([{ id: 1, candidateId: 10, regretHeldAt: new Date() }]);
    prisma.application.updateMany.mockResolvedValue({ count: 1 });
    expect(await heldRegrets.releaseIfConcluded(3)).toBe(1);
    expect(notifyCandidate).toHaveBeenCalledWith(10, 'ApplicationRejected', expect.any(String));
  });

  test('a rejection on a vacancy still open waits', async () => {
    prisma.vacancy.findUnique.mockResolvedValue(VACANCY);
    expect(await heldRegrets.releaseIfConcluded(3)).toBe(0);
    expect(prisma.application.findMany).not.toHaveBeenCalled();
    expect(notifyCandidate).not.toHaveBeenCalled();
  });
});

describe('My applications while the thank-you is held', () => {
  test('shows where the application stood, with no rejection reason or date', async () => {
    prisma.application.findMany.mockResolvedValue([
      { id: 1, status: 'Rejected', statusBeforeRejection: 'Interviewed', regretHeldAt: new Date(), rejectedAt: new Date(), rejectionReason: 'Your application was not successful on this occasion.', vacancy: { id: 3, title: 'Accountant' } },
      { id: 2, status: 'Rejected', statusBeforeRejection: 'InterviewScheduled', excoApprovalId: 8, regretHeldAt: new Date(), vacancy: { id: 4, title: 'Clerk' } },
      { id: 3, status: 'Rejected', statusBeforeRejection: 'UnderReview', regretHeldAt: null, rejectionReason: 'Your application was not successful on this occasion.', vacancy: { id: 5, title: 'Driver' } }
    ]);
    const res = { json: jest.fn() };
    await candidateController.myApplications({ user: { id: 7 } }, res);
    const [held, heldInterview, told] = res.json.mock.calls[0][0];
    expect(held).toEqual(expect.objectContaining({ status: 'Interviewed', rejectionReason: null, rejectedAt: null }));
    expect(held).not.toHaveProperty('regretHeldAt');
    expect(heldInterview.status).toBe('Shortlisted');
    expect(told).toEqual(expect.objectContaining({ status: 'Rejected', rejectionReason: 'Your application was not successful on this occasion.' }));
  });
});

describe('My applications - cut-off stages (15 Dec 2026)', () => {
  test('each invited stage with its date, venue and instructions - never the mark or the outcome', async () => {
    prisma.application.findMany.mockResolvedValue([
      { id: 1, status: 'Shortlisted', excoApprovalId: 8, vacancy: { id: 3, title: 'Accountant' } },
      { id: 2, status: 'Draft', vacancy: { id: 4, title: 'Clerk' } }
    ]);
    const ahead = new Date(Date.now() + 3 * 86400000);
    prisma.selectionStageResult.findMany.mockResolvedValue([
      { applicationId: 1, mark: 58, outcome: 'Fail', stage: { id: 6, name: 'Medical', position: 2, status: 'Recording', scheduledAt: ahead, venue: 'UCAA Clinic', instructions: null } },
      { applicationId: 1, mark: 85, outcome: 'Pass', stage: { id: 5, name: 'Written test', position: 1, status: 'Decided', scheduledAt: new Date('2026-12-01T06:00:00Z'), venue: 'Training room', instructions: 'Bring a pen.' } }
    ]);
    const res = { json: jest.fn() };
    await candidateController.myApplications({ user: { id: 7 } }, res);
    const [app, draft] = res.json.mock.calls[0][0];
    expect(prisma.selectionStageResult.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { applicationId: { in: [1] }, stage: { status: { not: 'Setup' } } }
    }));
    expect(app.selectionStages).toEqual([
      { id: 5, name: 'Written test', scheduledAt: new Date('2026-12-01T06:00:00Z'), venue: 'Training room', instructions: 'Bring a pen.', state: 'done' },
      { id: 6, name: 'Medical', scheduledAt: ahead, venue: 'UCAA Clinic', instructions: null, state: 'invited' }
    ]);
    expect(draft.selectionStages).toEqual([]);
  });
});
