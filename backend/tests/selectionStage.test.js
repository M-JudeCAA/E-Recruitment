jest.mock('../src/config/db', () => require('./__mocks__/db'));
jest.mock('../src/utils/mailer', () => ({ sendMail: jest.fn(() => Promise.resolve({ messageId: 'x' })) }));
jest.mock('../src/realtime/dashboardSocket', () => ({ broadcastDashboardEvent: jest.fn() }));
jest.mock('../src/services/candidateNotificationService', () => ({ notifyCandidate: jest.fn(() => Promise.resolve()) }));
jest.mock('../src/services/conflictOfInterestService', () => ({
  applicantAmong: jest.fn(() => Promise.resolve(null)),
  staffIdsAppliedFor: jest.fn(() => Promise.resolve([]))
}));
jest.mock('../src/services/excoDecisionService', () => ({
  ...jest.requireActual('../src/services/excoDecisionService'),
  evidence: jest.fn(() => Promise.resolve({ documentUrl: '/api/files/exco.pdf', documentName: 'EXCO.pdf', documentHash: 'h' })),
  announce: jest.fn(() => Promise.resolve())
}));

const prisma = require('../src/config/db');
const { notifyCandidate } = require('../src/services/candidateNotificationService');
const stages = require('../src/controllers/selectionStageController');

// Cut-off stages between EXCO's approval of the interview shortlist and the interviews (15 Dec 2026).

function mockRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}
const hro = { id: 50, role: 'Senior_HR_Officer', name: 'HR Person' };
const call = async (fn, req) => {
  const res = mockRes();
  await fn({ method: 'POST', originalUrl: '/x', body: {}, headers: {}, user: hro, ...req }, res);
  return res;
};
const app = (id, name) => ({ id, status: 'Shortlisted', candidateId: id * 10, candidate: { fullName: name } });
function stage(overrides = {}) {
  return {
    id: 7, vacancyId: 3, position: 1, name: 'Written test', kind: 'Scored', recordedBy: 'HR', rule: 'PassMark', passMark: 60, topN: null,
    status: 'Setup', assessors: [], results: [], marks: [], ...overrides
  };
}
const result = (applicationId, name, extra = {}) => ({
  id: applicationId * 100, applicationId, mark: null, fit: null, absent: false, sheetUrl: null, outcome: null, application: app(applicationId, name), ...extra
});

beforeEach(() => {
  jest.clearAllMocks();
  prisma.vacancy.findUnique.mockResolvedValue({ id: 3, jobRef: 'UCAA/1', title: 'Accountant', status: 'Open' });
  prisma.selectionStage.findMany.mockResolvedValue([]);
  prisma.selectionStage.count.mockResolvedValue(0);
  prisma.excoShortlistApproval.count.mockResolvedValue(1);
  prisma.application.count.mockResolvedValue(0);
  prisma.interviewRound.count.mockResolvedValue(0);
  prisma.excoDecision.findMany.mockResolvedValue([]);
  prisma.$transaction = jest.fn((fn) => fn(prisma));
});

describe('setting up', () => {
  test('a stage is added at the end; not once interviews are booked', async () => {
    prisma.selectionStage.findMany.mockResolvedValueOnce([{ position: 1 }]);
    await call(stages.create, { params: { vacancyId: '3' }, body: { name: 'Medical', kind: 'FitUnfit' } });
    expect(prisma.selectionStage.create).toHaveBeenCalledWith({ data: expect.objectContaining({ name: 'Medical', kind: 'FitUnfit', position: 2, vacancyId: 3 }) });
    prisma.interviewRound.count.mockResolvedValue(2);
    const res = await call(stages.create, { params: { vacancyId: '3' }, body: { name: 'Practical', passMark: 50 } });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'INTERVIEWS_BOOKED' }));
  });
});

describe('inviting', () => {
  const body = { scheduledAt: '2026-12-20T09:00', venue: 'Board Room' };

  test('waits for EXCO’s decision on the shortlist and for the stage before', async () => {
    prisma.selectionStage.findUnique.mockResolvedValue(stage());
    prisma.excoShortlistApproval.count.mockResolvedValue(0);
    let res = await call(stages.invite, { params: { stageId: '7' }, body });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'EXCO_SHORTLIST_DECISION_REQUIRED' }));
    prisma.excoShortlistApproval.count.mockResolvedValue(1);
    prisma.selectionStage.count.mockResolvedValue(1);
    res = await call(stages.invite, { params: { stageId: '7' }, body });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'PREVIOUS_STAGE_NOT_DECIDED' }));
  });

  test('a panel stage needs its assessors', async () => {
    prisma.selectionStage.findUnique.mockResolvedValue(stage({ recordedBy: 'Panel' }));
    const res = await call(stages.invite, { params: { stageId: '7' }, body });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'NO_ASSESSORS' }));
  });

  test('everyone still in the running is invited with the date and venue', async () => {
    prisma.selectionStage.findUnique.mockResolvedValue(stage());
    prisma.application.findMany.mockResolvedValue([{ id: 1, candidateId: 10 }, { id: 2, candidateId: 20 }]);
    prisma.selectionStage.updateMany.mockResolvedValue({ count: 1 });
    await call(stages.invite, { params: { stageId: '7' }, body });
    expect(prisma.selectionStage.updateMany).toHaveBeenCalledWith({
      where: { id: 7, status: 'Setup' }, data: expect.objectContaining({ status: 'Recording', venue: 'Board Room' })
    });
    expect(prisma.selectionStageResult.createMany).toHaveBeenCalledWith({ data: [{ stageId: 7, applicationId: 1 }, { stageId: 7, applicationId: 2 }], skipDuplicates: true });
    expect(notifyCandidate).toHaveBeenCalledWith(10, 'StageInvitation', expect.stringMatching(/Written test .* at Board Room/));
    expect(notifyCandidate).toHaveBeenCalledTimes(2);
  });
});

describe('recording and closing', () => {
  test('HR records a mark with the signed sheet, required the first time', async () => {
    prisma.selectionStage.findUnique.mockResolvedValue(stage({ status: 'Recording', results: [result(1, 'Ann')] }));
    let res = await call(stages.recordResult, { params: { stageId: '7', applicationId: '1' }, body: { mark: '72' } });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'SHEET_REQUIRED' }));
    res = await call(stages.recordResult, { params: { stageId: '7', applicationId: '1' }, body: { mark: '72' }, file: { filename: 's.pdf', path: 'x', originalname: 'Sheet.pdf' } });
    expect(prisma.selectionStageResult.update).toHaveBeenCalledWith({
      where: { id: 100 }, data: expect.objectContaining({ mark: 72, sheetUrl: '/api/files/s.pdf', recordedBy: 'HR Person (HR)' })
    });
  });

  test('closing needs every result, then writes each outcome; nobody is told', async () => {
    const notifyApprovers = jest.spyOn(require('../src/services/approvalNotificationService'), 'notifyApprovers').mockResolvedValue([]);
    const recording = stage({ status: 'Recording', results: [result(1, 'Ann', { mark: 72 }), result(2, 'Bob')] });
    prisma.selectionStage.findUnique.mockResolvedValue(recording);
    prisma.application.findMany.mockResolvedValue([]);
    let res = await call(stages.close, { params: { stageId: '7' } });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'STAGE_NOT_READY', missing: ['Bob'] }));
    prisma.selectionStage.findUnique.mockResolvedValue(stage({ status: 'Recording', results: [result(1, 'Ann', { mark: 72 }), result(2, 'Bob', { mark: 40 })] }));
    prisma.selectionStage.updateMany.mockResolvedValue({ count: 1 });
    res = await call(stages.close, { params: { stageId: '7' } });
    expect(prisma.selectionStageResult.update).toHaveBeenCalledWith({ where: { stageId_applicationId: { stageId: 7, applicationId: 1 } }, data: { outcome: 'Pass' } });
    expect(prisma.selectionStageResult.update).toHaveBeenCalledWith({ where: { stageId_applicationId: { stageId: 7, applicationId: 2 } }, data: { outcome: 'Fail' } });
    expect(notifyCandidate).not.toHaveBeenCalled();
    // The report is the DHRA's to present to EXCO.
    expect(notifyApprovers).toHaveBeenCalledWith('presentStageReport', expect.objectContaining({ taskId: 7 }));
    notifyApprovers.mockRestore();
  });
});

describe('EXCO’s decision', () => {
  const closed = () => stage({ status: 'Closed', results: [result(1, 'Ann', { mark: 72, outcome: 'Pass' }), result(2, 'Bob', { mark: 65, outcome: 'Pass' }), result(3, 'Cat', { mark: 40, outcome: 'Fail' })] });

  test('approved with changes: the failed and the struck off are rejected, their thank-you held', async () => {
    prisma.selectionStage.findUnique.mockResolvedValue(closed());
    prisma.selectionStage.updateMany.mockResolvedValue({ count: 1 });
    await call(stages.decideExco, { params: { stageId: '7' }, body: { decision: 'ApprovedWithChanges', struckOff: '[2]', excoReference: 'EXCO 9/2026' }, file: { path: 'x' } });
    expect(prisma.selectionStage.updateMany).toHaveBeenCalledWith({ where: { id: 7, status: 'Closed' }, data: expect.objectContaining({ status: 'Decided' }) });
    expect(prisma.application.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [2, 3] }, status: 'Shortlisted' },
      data: expect.objectContaining({ status: 'Rejected', regretHeldAt: expect.any(Date), statusBeforeRejection: 'Shortlisted', rejectionReason: 'Your application was not successful on this occasion.' })
    });
    expect(prisma.excoDecision.create).toHaveBeenCalledWith({ data: expect.objectContaining({ report: 'Stage', stageId: 7, decision: 'ApprovedWithChanges' }) });
    expect(notifyCandidate).not.toHaveBeenCalled();
  });

  test('only a pass can be struck off', async () => {
    prisma.selectionStage.findUnique.mockResolvedValue(closed());
    const res = await call(stages.decideExco, { params: { stageId: '7' }, body: { decision: 'ApprovedWithChanges', struckOff: '[3]' }, file: { path: 'x' } });
    expect(res.status).toHaveBeenCalledWith(422);
  });

  test('sent back: the stage records again, nobody is rejected', async () => {
    prisma.selectionStage.findUnique.mockResolvedValue(closed());
    prisma.selectionStage.updateMany.mockResolvedValue({ count: 1 });
    await call(stages.decideExco, { params: { stageId: '7' }, body: { decision: 'Rejected', nextStep: 'ReopenStage', comments: 'Re-mark question four for everyone' }, file: { path: 'x' } });
    expect(prisma.selectionStage.updateMany).toHaveBeenCalledWith({ where: { id: 7, status: 'Closed' }, data: expect.objectContaining({ status: 'Recording', reopenReason: 'Re-mark question four for everyone' }) });
    expect(prisma.selectionStageResult.updateMany).toHaveBeenCalledWith({ where: { stageId: 7 }, data: { outcome: null } });
    expect(prisma.application.updateMany).not.toHaveBeenCalled();
  });
});

describe('an assessor\'s place handed over (17 Dec 2026)', () => {
  const stagePanel = require('../src/controllers/stagePanelController');
  const verification = require('../src/services/committeeVerificationService');
  const recording = { ...stage({ recordedBy: 'Panel', status: 'Recording' }), vacancy: { id: 3, jobRef: 'UCAA/1', title: 'Accountant' } };
  const dan = { id: 31, stageId: 7, name: 'Dan Assessor', email: 'dan@caa.co.ug', token: 'd31', replacedAt: new Date('2026-12-17T08:00:00Z'), replacedById: 33, replacesId: null };
  const eve = { id: 33, stageId: 7, name: 'Eve New', email: 'eve@caa.co.ug', token: 'e33', replacedAt: null, replacedById: null, replacesId: 31 };
  beforeEach(() => {
    jest.spyOn(verification, 'isVerified').mockReturnValue(true);
    prisma.selectionStageAssessor.findMany.mockResolvedValue([dan, eve]);
    prisma.selectionStageResult.findUnique.mockResolvedValue({ id: 1, stageId: 7, applicationId: 1, absent: false });
  });

  test('the link of who handed over is closed while results are recorded', async () => {
    prisma.selectionStageAssessor.findUnique.mockResolvedValue({ ...dan, stage: recording });
    const res = await call(stagePanel.view, { params: { token: 'd31' } });
    expect(res.status).toHaveBeenCalledWith(410);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'SEAT_HANDED_OVER' }));
  });

  test('the substitute sees what was submitted before and can\'t change it', async () => {
    prisma.selectionStageAssessor.findUnique.mockResolvedValue({ ...eve, stage: recording });
    prisma.selectionStageMark.findMany.mockResolvedValue([{ assessorId: 31, applicationId: 1, mark: 72, fit: null, comment: null, submittedAt: new Date() }]);
    prisma.selectionStageResult.findMany.mockResolvedValue([
      result(1, 'Ann'), result(2, 'Bob')
    ]);
    const view = await call(stagePanel.view, { params: { token: 'e33' } });
    expect(view.json.mock.calls[0][0].candidates).toEqual([
      expect.objectContaining({ applicationId: 1, mark: null, submitted: true, inheritedFrom: 'Dan Assessor' }),
      expect.objectContaining({ applicationId: 2, mark: null, submitted: false, inheritedFrom: null })
    ]);
    const res = await call(stagePanel.saveMark, { params: { token: 'e33', applicationId: '1' }, body: { mark: 50, submit: true } });
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'SEAT_ALREADY_SCORED' }));
    expect(prisma.selectionStageMark.upsert).not.toHaveBeenCalled();
  });
});

describe('a report attached to the stage (31 Dec 2026)', () => {
  const file = { filename: 'r.pdf', path: '/nowhere/r.pdf', originalname: 'Examiner report.pdf' };

  test('HR attaches one while results are recorded or once closed - audited on the vacancy', async () => {
    prisma.selectionStage.findUnique.mockResolvedValue(stage({ status: 'Closed' }));
    prisma.selectionStage.updateMany.mockResolvedValue({ count: 1 });
    await call(stages.attachReport, { params: { stageId: '7' }, file });
    expect(prisma.selectionStage.updateMany).toHaveBeenCalledWith({
      where: { id: 7, status: { in: ['Recording', 'Closed'] } },
      data: expect.objectContaining({ reportUrl: '/api/files/r.pdf', reportName: 'Examiner report.pdf', reportUploadedById: 50 })
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ entityType: 'Vacancy', entityId: 3, action: 'Written test report attached: Examiner report.pdf' }) });
  });

  test('not before results are recorded, nor once EXCO has decided; a file is needed', async () => {
    prisma.selectionStage.findUnique.mockResolvedValue(stage({ status: 'Decided' }));
    expect((await call(stages.attachReport, { params: { stageId: '7' }, file })).status).toHaveBeenCalledWith(422);
    prisma.selectionStage.findUnique.mockResolvedValue(stage({ status: 'Recording' }));
    const res = await call(stages.attachReport, { params: { stageId: '7' } });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'REPORT_REQUIRED' }));
    expect(prisma.selectionStage.updateMany).not.toHaveBeenCalled();
  });
});
