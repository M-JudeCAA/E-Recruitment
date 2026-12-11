jest.mock('../src/config/db', () => require('./__mocks__/db'));
jest.mock('../src/services/candidateNotificationService', () => ({ notifyCandidate: jest.fn() }));
jest.mock('../src/utils/profileCompleteness', () => ({ isProfileComplete: jest.fn(() => true) }));

const prisma = require('../src/config/db');
const { notifyCandidate } = require('../src/services/candidateNotificationService');
const { checkAndFireCompletionEvent } = require('../src/services/profileCompletionService');

beforeEach(() => jest.clearAllMocks());

describe('the "profile complete" notice', () => {
  test('is sent once, by the save that marked the profile complete', async () => {
    prisma.candidate.findUnique.mockResolvedValue({ id: 7, profileCompletedAt: null });
    prisma.candidate.updateMany.mockResolvedValue({ count: 1 });
    await checkAndFireCompletionEvent(7);
    expect(prisma.candidate.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 7, profileCompletedAt: null } }));
    expect(notifyCandidate).toHaveBeenCalledTimes(1);
  });

  test('two saves landing together: the one that lost the race sends nothing', async () => {
    prisma.candidate.findUnique.mockResolvedValue({ id: 7, profileCompletedAt: null });
    prisma.candidate.updateMany.mockResolvedValue({ count: 0 });
    await checkAndFireCompletionEvent(7);
    expect(notifyCandidate).not.toHaveBeenCalled();
  });

  test('a profile already marked complete is left alone', async () => {
    prisma.candidate.findUnique.mockResolvedValue({ id: 7, profileCompletedAt: new Date() });
    await checkAndFireCompletionEvent(7);
    expect(prisma.candidate.updateMany).not.toHaveBeenCalled();
    expect(notifyCandidate).not.toHaveBeenCalled();
  });
});
