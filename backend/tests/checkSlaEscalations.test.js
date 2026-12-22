jest.mock('../src/config/db', () => require('./__mocks__/db'));
jest.mock('../src/services/notificationService', () => ({ notify: jest.fn().mockResolvedValue() }));
jest.mock('../src/services/conflictOfInterestService', () => ({ staffIdsAppliedFor: jest.fn().mockResolvedValue([]) }));

const prisma = require('../src/config/db');
const { notify } = require('../src/services/notificationService');
const { staffIdsAppliedFor } = require('../src/services/conflictOfInterestService');
const { run } = require('../scripts/checkSlaEscalations');

const hoursAgo = (h) => new Date(Date.now() - h * 60 * 60 * 1000);
const recipients = () => notify.mock.calls.map((c) => c[0]);

beforeEach(() => {
  jest.clearAllMocks();
  for (const model of ['vacancy', 'department', 'directorate', 'position', 'offer']) {
    prisma[model].findMany.mockResolvedValue([]);
    prisma[model].findUnique.mockResolvedValue({ createdById: 1 });
  }
  prisma.taskEscalation.findFirst.mockResolvedValue(null);
  prisma.slaPolicy.findUnique.mockResolvedValue({ durationHours: 48 });
  // The Managers: 1 added the item, 2 and 3 didn't.
  prisma.staffUser.findMany.mockResolvedValue([{ id: 1 }, { id: 2 }, { id: 3 }]);
  staffIdsAppliedFor.mockResolvedValue([]);
});

test('an overdue directorate or position escalates from Principal HR Officer to Manager, telling its approvers only', async () => {
  prisma.directorate.findMany.mockResolvedValue([{ id: 2, createdAt: hoursAgo(50), name: 'DSSER', importId: null }]);
  prisma.position.findMany.mockResolvedValue([
    { id: 7, createdAt: hoursAgo(10), name: 'Clerk', importId: null, department: { name: 'HR', directorate: { name: 'DHRA' } } } // not due yet
  ]);

  const summary = await run();

  expect(prisma.taskEscalation.create).toHaveBeenCalledTimes(1);
  expect(prisma.taskEscalation.create).toHaveBeenCalledWith({ data: { taskType: 'DirectorateApproval', taskId: 2, currentTier: 'Manager' } });
  expect(prisma.staffUser.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { role: 'Manager', active: true } }));
  // Never whoever added it.
  expect(recipients()).toEqual([2, 3]);
  expect(notify).toHaveBeenCalledWith(2, 'DirectorateApproval', 2, expect.stringMatching(/directorate approval \(Directorate DSSER\) has been waiting 50h/));
  expect(summary).toMatch(/1 task\(s\) escalated/);
});

test('a vacancy approval is never escalated to its creator nor to staff who applied for it', async () => {
  prisma.vacancy.findMany.mockResolvedValue([{ id: 5, createdAt: hoursAgo(60), approvalRequestedAt: null, jobRef: 'UCAA/ADV/EXT/001/2026', title: 'Accountant' }]);
  prisma.vacancy.findUnique.mockResolvedValue({ createdById: 2 });
  staffIdsAppliedFor.mockResolvedValue([3]);

  await run();

  expect(staffIdsAppliedFor).toHaveBeenCalledWith(5);
  expect(recipients()).toEqual([1]);
});

test("an offer still waiting for a Manager's check is a review: not escalated", async () => {
  prisma.offer.findMany.mockResolvedValue([{ id: 9, recommendedDate: hoursAgo(80), application: { vacancyId: 5, candidate: { fullName: 'Ann' }, vacancy: { title: 'Accountant' } } }]);
  prisma.offer.findUnique.mockResolvedValue({ recommendedById: 1, checkedById: null, checkedAt: null, application: { vacancyId: 5 } });

  await run();

  expect(prisma.taskEscalation.create).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
});

test('a checked offer escalates to the Directors, never its recommender or checker', async () => {
  prisma.offer.findMany.mockResolvedValue([{ id: 9, recommendedDate: hoursAgo(80), application: { vacancyId: 5, candidate: { fullName: 'Ann' }, vacancy: { title: 'Accountant' } } }]);
  prisma.offer.findUnique.mockResolvedValue({ recommendedById: 1, checkedById: 2, checkedAt: hoursAgo(10), application: { vacancyId: 5 } });

  await run();

  expect(prisma.taskEscalation.create).toHaveBeenCalledWith({ data: { taskType: 'OfferApproval', taskId: 9, currentTier: 'Director' } });
  expect(recipients()).toEqual([3]);
});

test('one import\'s overdue items escalate one by one but notify once, never the importer', async () => {
  const fromImport = { importId: 3, import: { fileName: 'org.xlsx' } };
  prisma.department.findMany.mockResolvedValue([{ id: 20, createdAt: hoursAgo(60), name: 'Payroll', directorate: { name: 'DF' }, ...fromImport }]);
  prisma.position.findMany.mockResolvedValue([
    { id: 30, createdAt: hoursAgo(60), name: 'Payroll Officer', department: { name: 'Payroll', directorate: { name: 'DF' } }, ...fromImport },
    { id: 31, createdAt: hoursAgo(60), name: 'Payroll Manager', department: { name: 'Payroll', directorate: { name: 'DF' } }, ...fromImport }
  ]);

  await run();

  expect(prisma.taskEscalation.create).toHaveBeenCalledTimes(3);
  expect(recipients()).toEqual([2, 3]);
  expect(notify).toHaveBeenCalledWith(2, 'DepartmentApproval', 20, expect.stringMatching(/^3 item\(s\) imported from org\.xlsx have been waiting 60h/));
});

test('already escalated to the top tier: nothing more happens', async () => {
  prisma.position.findMany.mockResolvedValue([{ id: 7, createdAt: hoursAgo(500), name: 'Clerk', importId: null, department: { name: 'HR', directorate: { name: 'DHRA' } } }]);
  prisma.taskEscalation.findFirst.mockResolvedValue({ currentTier: 'Director', escalatedAt: hoursAgo(100) });

  await run();

  expect(prisma.taskEscalation.create).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
});
