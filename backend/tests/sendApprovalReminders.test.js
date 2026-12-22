jest.mock('../src/config/db', () => require('./__mocks__/db'));
jest.mock('../src/utils/mailer', () => ({ sendMail: jest.fn().mockResolvedValue({}) }));
jest.mock('../src/services/inboxService', () => ({ forStaff: jest.fn() }));
jest.mock('../src/services/conflictOfInterestService', () => ({ vacancyIdsAppliedForByStaff: jest.fn().mockResolvedValue([]) }));
const conflict = require('../src/services/conflictOfInterestService');
const prisma = require('../src/config/db');
const { sendMail } = require('../src/utils/mailer');
const inbox = require('../src/services/inboxService');
const { run, reminderTime } = require('../scripts/sendApprovalReminders');

// Wednesday 14 Oct 2026, 10:00 in Kampala (07:00Z).
const NOW = new Date('2026-10-14T07:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

const vacancyItem = (id, waitedDays) => ({
  key: `vacancy-${id}-approveVacancy`, kind: 'Vacancy approval', title: `Vacancy ${id}`, waiting: `waiting ${waitedDays} days`,
  since: new Date(NOW.getTime() - waitedDays * DAY), notice: { taskType: 'VacancyApproval', taskId: id, vacancyId: id }
});

beforeEach(() => {
  jest.clearAllMocks();
  process.env.APP_TIMEZONE = 'Africa/Kampala';
  prisma.staffUser.findMany.mockResolvedValue([{ id: 7, role: 'Manager', name: 'Mary', email: 'mary@caa.co.ug' }]);
  prisma.staffUser.findUnique.mockResolvedValue({ id: 7, email: 'mary@caa.co.ug' });
  prisma.notification.findMany.mockResolvedValue([]);
  prisma.notification.findFirst.mockResolvedValue(null);
  prisma.notification.create.mockResolvedValue({});
  prisma.application.findMany.mockResolvedValue([]);
  prisma.vacancy.findMany.mockResolvedValue([]);
  conflict.vacancyIdsAppliedForByStaff.mockResolvedValue([]);
});

const inAppRows = () => prisma.notification.create.mock.calls.map((c) => c[0].data).filter((d) => d.channel === 'InApp');

describe('catching up on approvals already pending', () => {
  test('one in-app notice per request nobody told them about, and one email listing them', async () => {
    inbox.forStaff.mockResolvedValue({ items: [vacancyItem(1, 0), vacancyItem(2, 0), { key: 'closing-3', kind: 'Applications close', info: true }] });
    await run(NOW);

    expect(inAppRows().map((d) => [d.taskType, d.taskId])).toEqual([['VacancyApproval', 1], ['VacancyApproval', 2]]);
    expect(inAppRows()[0].link).toBe('/hr/inbox?item=vacancy-1-approveVacancy&fallback=%2Fhr%2Fvacancy%2F1');
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: 'mary@caa.co.ug', subject: '2 approvals waiting for you' }));
    expect(sendMail.mock.calls[0][0].html).toContain('Vacancy approval: Vacancy 1');
  });

  test('nothing for requests they were already told about', async () => {
    inbox.forStaff.mockResolvedValue({ items: [vacancyItem(1, 0)] });
    prisma.notification.findMany.mockResolvedValue([{ taskType: 'VacancyApproval', taskId: 1 }]);
    await run(NOW);
    expect(prisma.notification.create).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
  });
});

describe('the daily reminder', () => {
  beforeEach(() => prisma.notification.findMany.mockResolvedValue([{ taskType: 'VacancyApproval', taskId: 1 }, { taskType: 'VacancyApproval', taskId: 2 }]));

  test('lists what has waited a day or more, once a working day', async () => {
    inbox.forStaff.mockResolvedValue({ items: [vacancyItem(1, 3), vacancyItem(2, 0)] });
    await run(NOW);

    expect(inAppRows()).toEqual([expect.objectContaining({ taskType: 'PendingApprovalsDigest', link: '/hr/inbox', message: 'Still waiting for your approval - Vacancy approval: Vacancy 1 (waiting 3 days).' })]);
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ subject: 'An approval is waiting for you' }));
  });

  test('not twice in a day, not at weekends, not before 08:00', async () => {
    inbox.forStaff.mockResolvedValue({ items: [vacancyItem(1, 3)] });
    prisma.notification.findFirst.mockResolvedValue({ id: 99 });
    await run(NOW);
    expect(prisma.notification.create).not.toHaveBeenCalled();

    expect(reminderTime(new Date('2026-10-17T07:00:00.000Z'))).toBe(false); // Saturday
    expect(reminderTime(new Date('2026-10-14T04:00:00.000Z'))).toBe(false); // 07:00 Kampala
    expect(reminderTime(NOW)).toBe(true);
  });
});

test("one person's failure doesn't stop the rest", async () => {
  prisma.staffUser.findMany.mockResolvedValue([{ id: 7, role: 'Manager', name: 'A', email: 'a@caa.co.ug' }, { id: 8, role: 'Manager', name: 'B', email: 'b@caa.co.ug' }]);
  inbox.forStaff.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce({ items: [vacancyItem(1, 0)] });
  jest.spyOn(console, 'error').mockImplementation(() => {});
  await run(NOW);
  expect(inAppRows()).toEqual([expect.objectContaining({ recipientId: 8 })]);
  console.error.mockRestore();
});

describe('the applications summary in the morning email', () => {
  const fresh = [{ vacancyId: 3 }, { vacancyId: 3 }, { vacancyId: 4 }];
  const all = [...fresh, { vacancyId: 3 }, { vacancyId: 4 }, { vacancyId: 4 }];
  beforeEach(() => {
    inbox.forStaff.mockResolvedValue({ items: [] });
    prisma.application.findMany.mockImplementation(({ where }) => Promise.resolve(where.submittedDate ? fresh : all));
    prisma.vacancy.findMany.mockResolvedValue([
      { id: 3, jobRef: 'UCAA/ADV/INT/003/2026', title: 'Accountant', deadline: new Date('2026-10-30T14:00:00Z'), status: 'Open' },
      { id: 4, jobRef: 'UCAA/ADV/EXT/004/2026', title: 'Driver', deadline: new Date('2026-10-01T14:00:00Z'), status: 'Open' }
    ]);
  });

  test("counts yesterday's applications per vacancy, in one email with no in-app notice", async () => {
    await run(NOW);
    // Tuesday 13 Oct, 00:00 to 24:00 in Kampala.
    expect(prisma.application.findMany.mock.calls[0][0].where.submittedDate).toEqual({
      gte: new Date('2026-10-12T21:00:00.000Z'), lt: new Date('2026-10-13T21:00:00.000Z')
    });
    expect(sendMail).toHaveBeenCalledTimes(1);
    const mail = sendMail.mock.calls[0][0];
    expect(mail.subject).toBe('e-Recruitment: 3 new applications');
    expect(mail.html).toContain('3 new applications yesterday');
    expect(mail.html).toContain('UCAA/ADV/INT/003/2026 Accountant');
    expect(mail.html).toContain('applications closed');
    expect(inAppRows()).toEqual([]);
    expect(prisma.notification.create).toHaveBeenCalledWith({ data: expect.objectContaining({ channel: 'Email', taskType: 'PendingApprovalsDigest' }) });
  });

  test('Monday covers Friday to Sunday', async () => {
    await run(new Date('2026-10-19T07:00:00.000Z'));
    expect(prisma.application.findMany.mock.calls[0][0].where.submittedDate.gte).toEqual(new Date('2026-10-15T21:00:00.000Z'));
    expect(sendMail.mock.calls[0][0].html).toContain('since Fri, 16 Oct 2026');
  });

  test('approvals and applications go in the same email', async () => {
    prisma.notification.findMany.mockResolvedValue([{ taskType: 'VacancyApproval', taskId: 1 }]);
    inbox.forStaff.mockResolvedValue({ items: [vacancyItem(1, 3)] });
    await run(NOW);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0][0].subject).toBe('e-Recruitment: 1 approval waiting, 3 new applications');
    expect(sendMail.mock.calls[0][0].html).toContain('Vacancy approval: Vacancy 1');
    expect(sendMail.mock.calls[0][0].html).toContain('Accountant');
  });

  test('leaves out vacancies they applied for, and sends nothing when that is all', async () => {
    conflict.vacancyIdsAppliedForByStaff.mockResolvedValue([3, 4]);
    await run(NOW);
    expect(sendMail).not.toHaveBeenCalled();

    conflict.vacancyIdsAppliedForByStaff.mockResolvedValue([3]);
    await run(NOW);
    expect(sendMail.mock.calls[0][0].html).not.toContain('Accountant');
    expect(sendMail.mock.calls[0][0].subject).toBe('e-Recruitment: 1 new application');
  });

  test('not twice in a day, and nothing with no new applications', async () => {
    prisma.notification.findFirst.mockResolvedValue({ id: 5 });
    await run(NOW);
    expect(sendMail).not.toHaveBeenCalled();

    prisma.notification.findFirst.mockResolvedValue(null);
    prisma.application.findMany.mockResolvedValue([]);
    await run(NOW);
    expect(sendMail).not.toHaveBeenCalled();
  });
});

describe('reviewers are told once, never reminded', () => {
  const offerCheck = (id, waitedDays) => ({
    key: `offer-${id}`, kind: 'Offer to check', title: `Offer ${id}`, waiting: `waiting ${waitedDays} days`,
    since: new Date(NOW.getTime() - waitedDays * DAY), notice: { taskType: 'OfferApproval', taskId: id }, remind: false
  });

  test('a review step they were never told about gets its one notice', async () => {
    inbox.forStaff.mockResolvedValue({ items: [offerCheck(4, 3)] });
    await run(NOW);
    expect(inAppRows().map((d) => [d.taskType, d.taskId])).toEqual([['OfferApproval', 4]]);
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  test('once told, a review step is left out of the daily reminder; approvals stay in it', async () => {
    prisma.notification.findMany.mockResolvedValue([{ taskType: 'OfferApproval', taskId: 4 }, { taskType: 'VacancyApproval', taskId: 1 }]);
    inbox.forStaff.mockResolvedValue({ items: [offerCheck(4, 3)] });
    await run(NOW);
    expect(prisma.notification.create).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();

    inbox.forStaff.mockResolvedValue({ items: [offerCheck(4, 3), vacancyItem(1, 3)] });
    await run(NOW);
    expect(inAppRows()).toEqual([expect.objectContaining({ taskType: 'PendingApprovalsDigest', message: 'Still waiting for your approval - Vacancy approval: Vacancy 1 (waiting 3 days).' })]);
    expect(sendMail.mock.calls[0][0].html).not.toContain('Offer 4');
  });
});
