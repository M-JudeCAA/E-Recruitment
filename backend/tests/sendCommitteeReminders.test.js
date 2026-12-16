jest.mock('../src/config/db', () => require('./__mocks__/db'));
jest.mock('../src/utils/mailer', () => ({ sendMail: jest.fn() }));
jest.mock('../src/realtime/dashboardSocket', () => ({ broadcastDashboardEvent: jest.fn() }));

const prisma = require('../src/config/db');
const { sendMail } = require('../src/utils/mailer');
const { run } = require('../scripts/sendCommitteeReminders');

// Shortlisting committee members are reminded once a working day of what is
// waiting for them (16 Dec 2026). Kampala is UTC+3.
const WED_9AM = new Date('2026-12-16T06:00:00Z');
const SAT_9AM = new Date('2026-12-19T06:00:00Z');
const E1 = { id: 'e1e1e1', kind: 'Essential', label: 'Degree', weight: 1 };
const D1 = { id: 'd1d1d1', kind: 'Desirable', label: 'Masters', weight: 1 };
const MEMBERS = [
  { id: 1, name: 'Chair Person', email: 'chair@example.test', isChair: true, token: 't1', submittedAt: new Date(), remindedAt: null },
  { id: 2, name: 'Member Two', email: 'two@example.test', isChair: false, token: 't2', submittedAt: new Date(), remindedAt: null },
  { id: 3, name: 'Member Three', email: 'three@example.test', isChair: false, token: 't3', submittedAt: new Date(), remindedAt: new Date('2026-12-16T05:30:00Z') }
];
const exercise = { id: 7, vacancyId: 3, status: 'Moderation', scoring: 2, criteria: [E1, D1], members: MEMBERS, decisions: [], moderationStartedAt: new Date('2026-12-15T09:00:00Z') };

// Applicant 100: the chair and Member Two say Met, Member Three Not met.
const assignments = [[2, 3], [2, 3], [0, 3]].map(([e1, d1], i) => ({
  id: 1000 + i, memberId: MEMBERS[i].id, applicationId: 100, conflictAt: null, member: MEMBERS[i], calibration: false,
  application: { id: 100, candidate: { fullName: 'Candidate 100' } },
  ratings: [{ criterionId: 'e1e1e1', value: e1, comment: null }, { criterionId: 'd1d1d1', value: d1, comment: null }]
}));

beforeEach(() => {
  jest.clearAllMocks();
  process.env.APP_TIMEZONE = 'Africa/Kampala';
  prisma.shortlistExercise.findMany.mockResolvedValue([exercise]);
  prisma.shortlistAssignment.findMany.mockImplementation(({ where }) => Promise.resolve(where?.memberId ? assignments.filter((a) => a.memberId === where.memberId) : assignments));
  prisma.application.findMany.mockResolvedValue([{ id: 100, status: 'UnderReview', candidate: { fullName: 'Candidate 100', workExperience: [] } }]);
  prisma.shortlistRatingChange.findMany.mockResolvedValue([]);
  prisma.shortlistMember.updateMany.mockResolvedValue({ count: 1 });
  prisma.vacancy.findUnique.mockResolvedValue({ id: 3, jobRef: 'UCAA/1', title: 'Air Traffic Controller' });
  sendMail.mockResolvedValue({ messageId: 'x' });
});

test('during the discussion each member with a vote on a split item is reminded once, with what is waiting', async () => {
  await run(WED_9AM);
  // Member Three was already reminded today.
  expect(sendMail.mock.calls.map(([m]) => m.to).sort()).toEqual(['chair@example.test', 'two@example.test']);
  const chair = sendMail.mock.calls.find(([m]) => m.to === 'chair@example.test')[0].html;
  expect(chair).toMatch(/Review 1 disputed item/);
  expect(chair).toMatch(/end the discussion and rule/);
  expect(prisma.shortlistMember.updateMany).toHaveBeenCalledWith({ where: { id: 1, remindedAt: null }, data: { remindedAt: WED_9AM } });
});

test('nobody on a weekend, nor on the day the joint review started', async () => {
  await run(SAT_9AM);
  prisma.shortlistExercise.findMany.mockResolvedValue([{ ...exercise, moderationStartedAt: new Date('2026-12-16T05:00:00Z') }]);
  await run(WED_9AM);
  expect(sendMail).not.toHaveBeenCalled();
});

test('a reminder already claimed by another run is not sent again', async () => {
  prisma.shortlistMember.updateMany.mockResolvedValue({ count: 0 });
  await run(WED_9AM);
  expect(sendMail).not.toHaveBeenCalled();
});
