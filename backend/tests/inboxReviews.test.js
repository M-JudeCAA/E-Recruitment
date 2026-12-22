jest.mock('../src/config/db', () => require('./__mocks__/db'));
jest.mock('../src/services/vacancyProgressService', () => ({ progressFor: jest.fn() }));
jest.mock('../src/services/conflictOfInterestService', () => ({ conflictedVacancyIds: jest.fn(() => Promise.resolve([])) }));

const prisma = require('../src/config/db');
const vacancyProgress = require('../src/services/vacancyProgressService');
const inbox = require('../src/services/inboxService');

// The approvals the DHRA (a Director) acts on open in the Inbox's review
// panel, and the Manager sees them, view-only - neither has to find the
// button on the vacancy's page.

const VACANCY = { id: 7, jobRef: 'UCAA/ADV/EXT/001/2026', title: 'Pilot', status: 'Open', createdById: 2, department: { name: 'Flight Ops', directorate: { name: 'Operations' } } };

function setUp({ next = null, panels = [], exercises = [], handovers = [] } = {}) {
  prisma.delegation.findFirst.mockResolvedValue(null);
  prisma.vacancy.findMany.mockResolvedValue(next ? [VACANCY] : []);
  vacancyProgress.progressFor.mockResolvedValue(new Map(next ? [[VACANCY.id, { next, counts: { applicants: 0 } }]] : []));
  prisma.interviewPanel.findMany.mockResolvedValue(panels);
  prisma.shortlistExercise.findMany.mockResolvedValue(exercises);
  prisma.seatHandover.findMany.mockResolvedValue(handovers);
  prisma.staffUser.findMany.mockResolvedValue([{ id: 3, name: 'Sam SHRO' }]);
  prisma.offer.findMany.mockResolvedValue([]);
  prisma.dataSubjectRequest.findMany.mockResolvedValue([]);
  prisma.internalProfile.findMany.mockResolvedValue([]);
}

const itemsFor = async (id, role) => (await inbox.forStaff({ user: { id, type: 'staff', role } })).items;

const PANEL = { id: 31, vacancyId: 7, nominationSubmittedById: 3, nominationSubmittedAt: new Date('2026-12-10'), vacancy: { title: 'Pilot', jobRef: 'REF/1' }, _count: { panelists: 4 } };

beforeEach(() => jest.clearAllMocks());

describe('the interview panel waiting for the DHRA', () => {
  test('opens in the review panel for a Director, with its notice', async () => {
    setUp({ panels: [PANEL] });
    const item = (await itemsFor(9, 'Director')).find((i) => i.key === 'interview-panel-31');
    expect(item.review).toEqual({ type: 'interviewPanel', vacancyId: 7, panelId: 31 });
    expect(item.notice).toEqual({ taskType: 'InterviewPanelSubmitted', taskId: 31, vacancyId: 7 });
    expect(item.info).toBeUndefined();
  });

  test('a Manager sees it view-only: not waiting for them, no notice, no buttons', async () => {
    setUp({ panels: [PANEL] });
    const item = (await itemsFor(8, 'Manager')).find((i) => i.key === 'interview-panel-31');
    expect(item).toMatchObject({ info: true, viewOnly: true, group: 'later', notice: null, kind: 'Interview panel with the DHRA' });
    expect(item.review).toEqual({ type: 'interviewPanel', vacancyId: 7, panelId: 31, viewOnly: true });
  });

  test('not for a Principal HR Officer, nor the Director who submitted it', async () => {
    setUp({ panels: [PANEL] });
    expect((await itemsFor(5, 'Principal_HR_Officer')).some((i) => i.key === 'interview-panel-31')).toBe(false);
    setUp({ panels: [{ ...PANEL, nominationSubmittedById: 9 }] });
    expect((await itemsFor(9, 'Director')).some((i) => i.key === 'interview-panel-31')).toBe(false);
  });
});

test('a Manager sees the committee waiting for the DHRA, view-only; a Director has it as the vacancy\'s step', async () => {
  const exercise = { id: 12, vacancyId: 7, nominationSubmittedAt: new Date('2026-12-11'), vacancy: { title: 'Pilot', jobRef: 'REF/1' }, _count: { members: 5 } };
  setUp({ exercises: [exercise] });
  const item = (await itemsFor(8, 'Manager')).find((i) => i.key === 'vacancy-7-approveCommittee');
  expect(item).toMatchObject({ viewOnly: true, info: true, notice: null, kind: 'Committee with the DHRA' });
  expect(item.review).toEqual({ type: 'committee', vacancyId: 7, viewOnly: true });

  jest.clearAllMocks();
  setUp({ exercises: [exercise] });
  await itemsFor(9, 'Director');
  expect(prisma.shortlistExercise.findMany).not.toHaveBeenCalled();
});

describe('a report with the DHRA to present to EXCO', () => {
  const STEPS = {
    Shortlisting: { kind: 'attachExco', role: 'HR_Officer', upTo: 'Principal_HR_Officer', dhra: 'Shortlisting', tab: 'interviews', excludeStaffIds: [] },
    Interview: { kind: 'attachExcoReport', role: 'HR_Officer', dhra: 'Interview', tab: 'interviews', excludeStaffIds: [] },
    Stage: { kind: 'stageExco', role: 'HR_Officer', upTo: 'Principal_HR_Officer', dhra: 'Stage', stageId: 40, stageName: 'Written test', tab: 'interviews', excludeStaffIds: [] }
  };

  test.each([
    ['Shortlisting', 'vacancy-7-presentShortlist', { taskType: 'ShortlistSentToDhra', taskId: 7, vacancyId: 7 }, 'shortlisting report'],
    ['Interview', 'vacancy-7-presentInterviewReport', { taskType: 'InterviewReportReady', taskId: 7, vacancyId: 7 }, 'interview report'],
    ['Stage', 'stage-40-presentReport', { taskType: 'StageReportReady', taskId: 40, vacancyId: 7 }, 'Written test report']
  ])('%s: a Director gets it to open, with its notice', async (report, key, notice, what) => {
    setUp({ next: STEPS[report] });
    const item = (await itemsFor(9, 'Director')).find((i) => i.key === key);
    // Presenting is a review: told once, never in the daily reminder.
    expect(item).toMatchObject({ kind: 'Present to EXCO', notice, remind: false });
    expect(item.review).toMatchObject({ type: 'exco', report, vacancyId: 7, what });
    expect(item.info).toBeUndefined();
  });

  test('a Manager sees it view-only', async () => {
    setUp({ next: STEPS.Interview });
    const item = (await itemsFor(8, 'Manager')).find((i) => i.key === 'vacancy-7-presentInterviewReport');
    expect(item).toMatchObject({ kind: 'With the DHRA for EXCO', viewOnly: true, info: true, notice: null });
  });

  test('HR still has the step itself; nobody below a Manager gets the presenting item', async () => {
    setUp({ next: STEPS.Shortlisting });
    const items = await itemsFor(4, 'HR_Officer');
    expect(items.some((i) => i.key === 'vacancy-7-attachExco')).toBe(true);
    expect(items.some((i) => i.key === 'vacancy-7-presentShortlist')).toBe(false);
  });
});

test('sending the shortlist to the DHRA opens in the review panel', async () => {
  setUp({ next: { kind: 'sendShortlist', role: 'Principal_HR_Officer', tab: 'committee', excludeStaffIds: [] } });
  const item = (await itemsFor(8, 'Manager')).find((i) => i.key === 'vacancy-7-sendShortlist');
  expect(item.review).toEqual({ type: 'sendShortlist', vacancyId: 7 });
  // Reviewing the committee's result is not an approval: told once, never reminded.
  expect(item.remind).toBe(false);
});

describe('a seat handover', () => {
  const HANDOVER = {
    id: 5, vacancyId: 7, kind: 'Interview', sourceId: 31, fromId: 60, fromName: 'Dr Kato', name: 'Owen Okello', email: 'owen@caa.co.ug',
    title: 'Chief Pilot', externalReason: null, reason: 'Away on duty for a month', requestedVia: 'HR', requestedById: 3, createdAt: new Date('2026-12-12')
  };

  test('opens in the review panel with the place, the substitute and who asked', async () => {
    setUp({ handovers: [HANDOVER] });
    prisma.vacancy.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 7, title: 'Pilot', jobRef: 'REF/1' }]);
    prisma.interviewPanelist.findMany.mockResolvedValue([{ id: 60, isChair: true, isSecretary: false }]);
    const item = (await itemsFor(5, 'Principal_HR_Officer')).find((i) => i.key === 'seat-handover-5');
    expect(item.review).toMatchObject({
      type: 'handover', id: 5, kind: 'Interview', what: 'interview panel', fromName: 'Dr Kato', fromRole: 'Chair',
      name: 'Owen Okello', email: 'owen@caa.co.ug', title: 'Chief Pilot', reason: 'Away on duty for a month', askedBy: 'Sam SHRO'
    });
  });

  test('asked by the member on their link', async () => {
    setUp({ handovers: [{ ...HANDOVER, requestedVia: 'Link', requestedById: null, kind: 'Stage' }] });
    const item = (await itemsFor(5, 'Principal_HR_Officer')).find((i) => i.key === 'seat-handover-5');
    expect(item.review).toMatchObject({ askedBy: 'Dr Kato, on their link', fromRole: null, what: 'assessors' });
  });
});
