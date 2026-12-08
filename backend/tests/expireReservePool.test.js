jest.mock('../src/config/db', () => require('./__mocks__/db'));
jest.mock('../src/services/candidateNotificationService', () => ({ notifyCandidate: jest.fn(() => Promise.resolve()) }));
jest.mock('../src/services/notificationService', () => ({ notify: jest.fn(() => Promise.resolve()) }));
jest.mock('../src/services/conflictOfInterestService', () => ({ staffIdsAppliedFor: jest.fn(() => Promise.resolve([52])) }));

const prisma = require('../src/config/db');
const { notifyCandidate } = require('../src/services/candidateNotificationService');
const { notify } = require('../src/services/notificationService');
const reservePool = require('../src/services/reservePoolService');
const job = require('../scripts/expireReservePool');

// The reserve list is kept for reservePoolMonths (default 6) after the merit
// list is approved; then the remaining reserves' applications end.

beforeEach(() => {
  jest.clearAllMocks();
  prisma.setting.findUnique.mockResolvedValue(null);
  prisma.application.updateMany.mockResolvedValue({ count: 1 });
  prisma.staffUser.findMany.mockResolvedValue([{ id: 51 }, { id: 52 }]);
});

describe('the retention period', () => {
  test('counts calendar months, the end of a short month included', () => {
    expect(reservePool.addMonths(new Date('2026-01-31T09:00:00Z'), 1).toISOString()).toBe('2026-02-28T09:00:00.000Z');
    expect(reservePool.expiresAt(new Date('2026-06-15T09:00:00Z'), 6).toISOString()).toBe('2026-12-15T09:00:00.000Z');
    expect(reservePool.cutoff(6, new Date('2026-12-08T00:00:00Z')).toISOString()).toBe('2026-06-08T00:00:00.000Z');
  });

  test('is six months unless HR changes the setting', async () => {
    expect(await reservePool.months()).toBe(6);
    prisma.setting.findUnique.mockResolvedValue({ key: 'reservePoolMonths', value: 3 });
    expect(await reservePool.months()).toBe(3);
  });
});

describe('closing lapsed reserve lists', () => {
  const now = new Date('2026-12-08T10:00:00Z');
  const lapsed = (id, extra = {}) => ({
    id, candidateId: id * 10, vacancyId: 3, meritRank: 2, meritApprovedAt: new Date('2026-05-01T00:00:00Z'),
    vacancy: { title: 'Accountant', jobRef: 'UCAA/1' }, ...extra
  });

  test('ends each waiting reserve\'s application past the period, tells them and the Principal HR Officers', async () => {
    prisma.application.findMany.mockResolvedValue([lapsed(1), lapsed(2)]);
    const summary = await job.run(now);

    const where = prisma.application.findMany.mock.calls[0][0].where;
    expect(where).toEqual({
      meritStatus: 'Approved', meritListStatus: 'Reserve', status: 'Interviewed', offer: null,
      meritApprovedAt: { lte: new Date('2026-06-08T10:00:00Z') }
    });
    expect(prisma.application.updateMany).toHaveBeenCalledWith({
      where: { id: 1, ...where },
      data: expect.objectContaining({
        status: 'Rejected', statusBeforeRejection: 'Interviewed', meritListStatus: null, meritStatus: null, meritRank: null,
        rejectionReason: 'The vacancy has closed.'
      })
    });
    expect(notifyCandidate).toHaveBeenCalledTimes(2);
    // Thanked and told the vacancy has closed - never why.
    const notice = notifyCandidate.mock.calls[0][2];
    expect(notice).toBe('Thank you for your interest in the position of Accountant at UCAA, and for the time and effort you gave to our selection process. '
      + 'The vacancy has now closed. We encourage you to apply for future vacancies that match your skills and experience.');
    expect(notice).not.toMatch(/reserve|month/i);
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'Application rejected (reserve list lapsed)' }) });
    // Once per vacancy, and not to the Principal HR Officer who applied for it.
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(51, 'ReserveListLapsed', 3, expect.stringContaining('2 reserves'), { email: false });
    expect(summary).toMatch(/2 reserve\(s\) on 1 vacancy/);
  });

  test('leaves a reserve who was promoted or offered meanwhile', async () => {
    prisma.application.findMany.mockResolvedValue([lapsed(1)]);
    prisma.application.updateMany.mockResolvedValue({ count: 0 });
    await job.run(now);
    expect(notifyCandidate).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });
});
