jest.mock('../src/config/db', () => require('./__mocks__/db'));
jest.mock('../src/utils/mailer', () => ({ sendMail: jest.fn() }));
jest.mock('../src/realtime/dashboardSocket', () => ({ broadcastDashboardEvent: jest.fn() }));
jest.mock('../src/services/candidateNotificationService', () => ({ notifyCandidate: jest.fn(() => Promise.resolve()) }));
jest.mock('../src/services/conflictOfInterestService', () => ({
  applicantAmong: jest.fn(() => Promise.resolve(null)),
  conflictedVacancyIds: jest.fn(() => Promise.resolve([])),
  staffIdsAppliedFor: jest.fn(() => Promise.resolve([]))
}));
// The two-step sign-in has its own suite (committeeVerification.test.js).
jest.mock('../src/services/committeeVerificationService', () => ({
  ...jest.requireActual('../src/services/committeeVerificationService'), isVerified: jest.fn(() => true)
}));

const prisma = require('../src/config/db');
const { sendMail } = require('../src/utils/mailer');
const { notifyCandidate } = require('../src/services/candidateNotificationService');
const verification = require('../src/services/committeeVerificationService');
const hr = require('../src/controllers/interviewPanelController');
const link = require('../src/controllers/interviewPanelistController');
const meritList = require('../src/services/meritListService');

// Interview scoring in the system (UAT, 8 Dec 2026).

function mockRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  res.setHeader = jest.fn();
  return res;
}

const SHEET = [{ id: 'a', label: 'Knowledge', maxMarks: 60 }, { id: 'b', label: 'Communication', maxMarks: 40 }];
const VACANCY = { id: 3, jobRef: 'UCAA/1', title: 'Accountant', positionsRequired: 1, status: 'Open' };
const PANELISTS = [
  { id: 1, name: 'Chair Person', email: 'chair@caa.co.ug', isChair: true, isSecretary: false, token: 't1' },
  { id: 2, name: 'Member Two', email: 'two@caa.co.ug', isChair: false, isSecretary: false, token: 't2' },
  { id: 3, name: 'Member Three', email: 'three@caa.co.ug', isChair: false, isSecretary: false, token: 't3' },
  // The secretary scores nobody (UAT, 14 Dec 2026).
  { id: 4, name: 'Secretary Four', email: 'four@caa.co.ug', isChair: false, isSecretary: true, token: 't4' }
];
function panel(overrides = {}) {
  return { id: 9, vacancyId: 3, status: 'Scoring', nominationStatus: 'Approved', criteria: SHEET, competencyWeight: 30, panelists: PANELISTS, vacancy: VACANCY, ...overrides };
}
const score = (panelistId, a, b, extra = {}) => ({ id: 100 + panelistId, panelistId, marks: { a, b }, comments: {}, comment: null, conflictAt: null, conflictReason: null, submittedAt: new Date(), changes: [], ...extra });
function round(id, scores, extra = {}) {
  return {
    id, applicationId: id * 10, roundNumber: 1, scheduledDate: new Date(Date.now() + 86400000), status: 'Scheduled',
    competencyScore: null, panelReviewedAt: null, application: { id: id * 10, status: 'InterviewScheduled', candidateId: id * 100, candidate: { fullName: `Candidate ${id}`, candidateType: 'External' } },
    panelScores: scores, ...extra
  };
}

const params = { vacancyId: '3' };
const hro = { id: 50, role: 'Senior_HR_Officer', name: 'HR Person' };
const dhra = { id: 60, role: 'Director' };
const call = async (fn, req) => {
  const res = mockRes();
  await fn({ method: 'POST', originalUrl: '/x', body: {}, params, headers: {}, ...req }, res);
  return res;
};

beforeEach(() => {
  jest.clearAllMocks();
  process.env.INTERNAL_EMAIL_DOMAIN = 'caa.co.ug';
  prisma.vacancy.findUnique.mockResolvedValue(VACANCY);
  prisma.interviewPanel.findUnique.mockResolvedValue(panel());
  prisma.interviewPanel.updateMany.mockResolvedValue({ count: 1 });
  prisma.interviewRound.updateMany.mockResolvedValue({ count: 0 });
  prisma.interviewRound.findMany.mockResolvedValue([]);
  prisma.staffUser.findMany.mockResolvedValue([{ id: 60 }]);
  prisma.delegation.findMany.mockResolvedValue([]);
  prisma.delegation.findFirst.mockResolvedValue(null);
  prisma.notification.findMany.mockResolvedValue([]);
  prisma.application.findFirst.mockResolvedValue(null);
  sendMail.mockResolvedValue({ messageId: 'x' });
});

describe('the panel follows EXCO’s decision on the shortlist (15 Dec 2026)', () => {
  test('it can\'t be set up before EXCO’s decision is recorded', async () => {
    prisma.excoShortlistApproval.count.mockResolvedValue(0);
    const res = await call(hr.create, { user: hro });
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'EXCO_SHORTLIST_DECISION_REQUIRED' }));
    expect(prisma.interviewPanel.create).not.toHaveBeenCalled();
  });

  test('it can once EXCO has approved the shortlist', async () => {
    prisma.excoShortlistApproval.count.mockResolvedValue(1);
    prisma.interviewPanel.create.mockResolvedValue(panel());
    await call(hr.create, { user: hro });
    expect(prisma.interviewPanel.create).toHaveBeenCalled();
  });
});

describe('the DHRA approves the panel', () => {
  test('HR submits it and every Director is told', async () => {
    prisma.interviewPanel.findUnique.mockResolvedValue(panel({ status: 'Setup', nominationStatus: 'Draft' }));
    const res = await call(hr.submitNomination, { user: hro });
    expect(res.status).not.toHaveBeenCalled();
    expect(prisma.interviewPanel.updateMany).toHaveBeenCalledWith({
      where: { id: 9, nominationStatus: 'Draft' }, data: expect.objectContaining({ nominationStatus: 'Submitted', nominationSubmittedById: 50 })
    });
    expect(prisma.notification.create).toHaveBeenCalledWith({ data: expect.objectContaining({ recipientId: 60, taskType: 'InterviewPanelSubmitted' }) });
  });

  test('a panel needs three panelists and a chair', async () => {
    prisma.interviewPanel.findUnique.mockResolvedValue(panel({ status: 'Setup', nominationStatus: 'Draft', panelists: PANELISTS.slice(0, 2) }));
    const res = await call(hr.submitNomination, { user: hro });
    expect(res.status).toHaveBeenCalledWith(422);
  });

  test('the secretary does not count towards the three - they don\'t score', async () => {
    prisma.interviewPanel.findUnique.mockResolvedValue(panel({ status: 'Setup', nominationStatus: 'Draft', panelists: [PANELISTS[0], PANELISTS[1], PANELISTS[3]] }));
    const res = await call(hr.submitNomination, { user: hro });
    expect(res.status).toHaveBeenCalledWith(422);
    expect(res.json).toHaveBeenCalledWith({ error: expect.stringMatching(/3 panelists who score candidates/) });
  });

  test('the secretary can be changed only before scoring opens', async () => {
    const res = await call(hr.updatePanelist, { user: hro, params: { vacancyId: '3', panelistId: '3' }, body: { isSecretary: true } });
    expect(res.status).toHaveBeenCalledWith(422);
    expect(res.json).toHaveBeenCalledWith({ error: expect.stringMatching(/only be changed before scoring opens/) });
  });

  test('the submitter cannot approve it', async () => {
    prisma.interviewPanel.findUnique.mockResolvedValue(panel({ status: 'Setup', nominationStatus: 'Submitted', nominationSubmittedById: 60 }));
    const res = await call(hr.approveNomination, { user: dhra });
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'SELF_APPROVAL' }));
  });

  test('scoring opens only once approved', async () => {
    prisma.interviewPanel.findUnique.mockResolvedValue(panel({ status: 'Setup', nominationStatus: 'Submitted' }));
    const res = await call(hr.openScoring, { user: hro });
    expect(res.status).toHaveBeenCalledWith(422);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'NOMINATION_NOT_APPROVED' }));
  });

  test('opening scoring takes on the booked interviews and emails every panelist their link', async () => {
    prisma.interviewPanel.findUnique.mockResolvedValue(panel({ status: 'Setup', sheetLockedAt: new Date() }));
    prisma.interviewRound.count.mockResolvedValue(4);
    const res = await call(hr.openScoring, { user: hro });
    expect(prisma.interviewRound.updateMany).toHaveBeenCalledWith({
      where: { panelId: null, status: 'Scheduled', resultsRecordedAt: null, application: { vacancyId: 3 } }, data: { panelId: 9 }
    });
    expect(sendMail).toHaveBeenCalledTimes(4);
    // The secretary is told they don't score.
    expect(sendMail.mock.calls[3][0].html).toMatch(/As secretary you don't score the candidates/);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ interviews: 4 }));
  });
});

describe('who sits on the panel', () => {
  test('never an applicant for the vacancy', async () => {
    prisma.interviewPanel.findUnique.mockResolvedValue(panel({ status: 'Setup', nominationStatus: 'Draft' }));
    prisma.application.findFirst.mockResolvedValue({ id: 1 });
    const res = await call(hr.addPanelist, { user: hro, body: { name: 'New Person', email: 'new@caa.co.ug' } });
    expect(res.status).toHaveBeenCalledWith(422);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'PANELIST_IS_APPLICANT' }));
  });

  test('someone from outside UCAA only with a reason', async () => {
    prisma.interviewPanel.findUnique.mockResolvedValue(panel({ status: 'Setup', nominationStatus: 'Draft' }));
    const res = await call(hr.addPanelist, { user: hro, body: { name: 'Outside Expert', email: 'expert@example.com' } });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'EXTERNAL_REASON_REQUIRED' }));
  });
});

describe('closing the panel', () => {
  const ready = [
    round(1, [score(1, 50, 35), score(2, 48, 34), score(3, 52, 33)], { competencyScore: 70 }), // oral 84, final 79.8
    round(2, [score(1, 30, 20), score(2, 32, 22), score(3, 28, 20)], { competencyScore: 60 }) // oral 50.7, final 53.5
  ];

  test('refuses while a candidate is unscored or a competency score is missing - totals far apart are no bar', async () => {
    prisma.interviewRound.findMany.mockResolvedValue([
      round(1, []),
      round(2, [score(1, 55, 38), score(2, 35, 25), score(3, 50, 30)], { competencyScore: 60 }), // 93 vs 60
      round(3, [score(1, 50, 30), score(2, 50, 30), score(3, 50, 30)])
    ]);
    const res = await call(hr.close, { user: hro });
    expect(res.status).toHaveBeenCalledWith(422);
    const body = res.json.mock.calls[0][0];
    expect(body.code).toBe('PANEL_NOT_READY');
    expect(body.blockers).toEqual({ notScored: ['Candidate 1'], tooFew: [], assessments: ['Candidate 3 (Competency assessment)'], drafts: [] });
  });

  test('marks saved but never submitted need HR to confirm they will not count', async () => {
    prisma.interviewRound.findMany.mockResolvedValue([round(1, [score(1, 50, 35), score(2, 48, 34), score(3, 10, 10, { submittedAt: null })], { competencyScore: 70 })]);
    const res = await call(hr.close, { user: hro });
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'SCORES_NOT_SUBMITTED', drafts: ['Member Three (Candidate 1)'] }));
  });

  test('writes each final score onto its round; everyone Interviewed, nobody told until EXCO decides', async () => {
    const notifyApprovers = jest.spyOn(require('../src/services/approvalNotificationService'), 'notifyApprovers').mockResolvedValue([]);
    prisma.interviewRound.findMany.mockResolvedValue(ready);
    prisma.interviewRound.updateMany.mockResolvedValue({ count: 1 });
    prisma.interviewRound.findFirst.mockResolvedValue(null);
    prisma.application.findUnique.mockResolvedValue({ status: 'InterviewScheduled' });
    prisma.$transaction = jest.fn((fn) => fn(prisma));
    await call(hr.close, { user: hro });
    expect(prisma.interviewPanel.updateMany).toHaveBeenCalledWith({ where: { id: 9, status: 'Scoring' }, data: expect.objectContaining({ status: 'Closed' }) });
    expect(prisma.interviewRound.updateMany).toHaveBeenCalledWith({
      where: { id: 1, status: 'Scheduled' }, data: expect.objectContaining({ status: 'Completed', score: 79.8, oralScore: 84, recommendation: 'Shortlist' })
    });
    expect(prisma.interviewRound.updateMany).toHaveBeenCalledWith({
      where: { id: 2, status: 'Scheduled' }, data: expect.objectContaining({ score: 53.5, recommendation: 'Reject' })
    });
    expect(prisma.application.update).toHaveBeenCalledWith({ where: { id: 10 }, data: { status: 'Interviewed' } });
    expect(prisma.application.update).toHaveBeenCalledWith({ where: { id: 20 }, data: { status: 'Interviewed' } });
    expect(notifyCandidate).not.toHaveBeenCalled();
    // The report is the DHRA's to present to EXCO.
    expect(notifyApprovers).toHaveBeenCalledWith('presentInterviewReport', expect.objectContaining({ taskId: 3, vacancyId: 3 }));
    notifyApprovers.mockRestore();
  });

  test('an assessment mark needs the signed result sheet the first time', async () => {
    prisma.interviewRound.findFirst.mockResolvedValue(round(1, []));
    const res = await call(hr.recordAssessment, { user: hro, params: { vacancyId: '3', roundId: '1', assessmentId: 'competency' }, body: { score: '65' } });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'SHEET_REQUIRED' }));
  });

  test('HR can enter a mark for any of the panel’s assessments, with the sheet', async () => {
    const split = [{ id: 'psy', label: 'Psychometric test', weight: 20 }, { id: 'prac', label: 'Practical test', weight: 20 }];
    prisma.interviewPanel.findUnique.mockResolvedValue(panel({ assessments: split, competencyWeight: 40 }));
    prisma.interviewRound.findFirst.mockResolvedValue(round(1, [], { assessmentMarks: { psy: { mark: 60, sheetUrl: '/api/files/old.pdf', sheetName: 'old.pdf' } } }));
    let res = await call(hr.recordAssessment, { user: hro, params: { vacancyId: '3', roundId: '1', assessmentId: 'nope' }, body: { score: '65' } });
    expect(res.status).toHaveBeenCalledWith(404);
    res = await call(hr.recordAssessment, { user: hro, params: { vacancyId: '3', roundId: '1', assessmentId: 'prac' }, body: { score: '120' }, file: { filename: 'new.pdf', path: 'x', originalname: 'prac.pdf' } });
    expect(res.status).toHaveBeenCalledWith(400);
    await call(hr.recordAssessment, { user: hro, params: { vacancyId: '3', roundId: '1', assessmentId: 'prac' }, body: { score: '72.5' }, file: { filename: 'new.pdf', path: 'x', originalname: 'prac.pdf' } });
    expect(prisma.interviewRound.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { assessmentMarks: {
        psy: { mark: 60, sheetUrl: '/api/files/old.pdf', sheetName: 'old.pdf' },
        prac: expect.objectContaining({ mark: 72.5, sheetUrl: '/api/files/new.pdf', sheetName: 'prac.pdf', by: 'HR Person (HR)', byStaffId: 50 })
      } }
    });
  });

  test('the merit list waits for the panel to close and for EXCO to approve its report', async () => {
    prisma.interviewPanel.findUnique.mockResolvedValue({ status: 'Scoring', excoDocumentUrl: null });
    await expect(meritList.propose(3, [10], {}, 50)).rejects.toMatchObject({ code: 'PANEL_NOT_CLOSED' });
    prisma.interviewPanel.findUnique.mockResolvedValue({ status: 'Closed', excoDocumentUrl: null });
    await expect(meritList.propose(3, [10], {}, 50)).rejects.toMatchObject({ code: 'EXCO_REPORT_APPROVAL_REQUIRED' });
  });
});

describe('a panelist\'s link', () => {
  const asPanelist = (p, extra = {}) => ({ ...PANELISTS[p - 1], panel: panel(), ...extra });
  const linkCall = (fn, p, req = {}) => call(fn, { params: { token: `t${p}`, roundId: '1' }, ...req });
  beforeEach(() => {
    prisma.interviewPanelist.findUnique.mockImplementation(({ where }) => Promise.resolve(asPanelist(Number(where.token.slice(1)))));
    prisma.application.findUnique.mockResolvedValue({ id: 10, vacancyId: 3, candidateId: 100, documents: [], candidate: { fullName: 'Candidate 1' } });
  });

  test('the secretary enters the assessment marks on their link, with the signed sheet (15 Dec 2026)', async () => {
    prisma.interviewRound.findFirst.mockResolvedValue(round(1, []));
    const file = { filename: 'sheet.pdf', path: 'x', originalname: 'competency.pdf' };
    let res = await linkCall(link.enterMark, 2, { params: { token: 't2', roundId: '1', assessmentId: 'competency' }, body: { score: '70' }, file });
    expect(res.status).toHaveBeenCalledWith(403);
    res = await linkCall(link.enterMark, 4, { params: { token: 't4', roundId: '1', assessmentId: 'competency' }, body: { score: '70' } });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'SHEET_REQUIRED' }));
    await linkCall(link.enterMark, 4, { params: { token: 't4', roundId: '1', assessmentId: 'competency' }, body: { score: '70' }, file });
    expect(prisma.interviewRound.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { assessmentMarks: { competency: expect.objectContaining({ mark: 70, sheetUrl: '/api/files/sheet.pdf', by: 'Secretary Four (secretary)', byStaffId: null }) } }
    });
  });

  test('opens nothing without the second sign-in step', async () => {
    verification.isVerified.mockReturnValueOnce(false);
    const res = await linkCall(link.view, 1);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'VERIFICATION_REQUIRED', method: 'code' }));
  });

  test('any candidate on the list can be scored, whatever time the interview was booked for', async () => {
    prisma.interviewRound.findMany.mockResolvedValue([round(1, [])]); // booked for tomorrow
    const res = await linkCall(link.saveMarks, 1, { body: { marks: { a: 50 } } });
    expect(res.status).not.toHaveBeenCalled();
    expect(prisma.interviewScore.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { panelistId_interviewRoundId: { panelistId: 1, interviewRoundId: 1 } }, update: expect.objectContaining({ marks: { a: 50 } })
    }));
  });

  test('a mark above the criterion\'s maximum is refused', async () => {
    prisma.interviewRound.findMany.mockResolvedValue([round(1, [])]);
    const res = await linkCall(link.saveMarks, 1, { body: { marks: { b: 45 } } });
    expect(res.status).toHaveBeenCalledWith(400);
  });

  test('submitting needs every criterion marked', async () => {
    prisma.interviewRound.findMany.mockResolvedValue([round(1, [])]);
    const res = await linkCall(link.submit, 1, { body: { marks: { a: 50 } } });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(prisma.interviewScore.updateMany).not.toHaveBeenCalled();
  });

  test('other panelists\' marks stay hidden until everyone has scored the candidate', async () => {
    prisma.interviewRound.findMany.mockResolvedValue([round(1, [score(1, 50, 30), score(2, 40, 30)])]);
    let res = await linkCall(link.candidate, 1);
    let body = res.json.mock.calls[0][0];
    expect(body.panel).toBeNull();
    expect(body.waitingFor).toEqual(['Member Three']);
    prisma.interviewRound.findMany.mockResolvedValue([round(1, [score(1, 50, 30), score(2, 40, 30), score(3, 45, 30)])]);
    res = await linkCall(link.candidate, 1);
    body = res.json.mock.calls[0][0];
    expect(body.panel.scores.map((s) => s.total)).toEqual([80, 70, 75]);
    expect(body.panel.oral).toBe(75);
  });

  test('a panelist changes their own submitted marks any time before close, with a reason, kept - however close the totals', async () => {
    prisma.interviewRound.findMany.mockResolvedValue([round(1, [score(1, 50, 30), score(2, 40, 25), score(3, 50, 32)])]);
    let res = await linkCall(link.revise, 2, { body: { marks: { a: 50, b: 30 }, reason: 'short' } });
    expect(res.status).toHaveBeenCalledWith(400);
    prisma.$transaction = jest.fn((ops) => Promise.all(ops));
    res = await linkCall(link.revise, 2, { body: { marks: { a: 50, b: 30 }, reason: 'Discussed the answer on budgeting again' } });
    expect(res.status).not.toHaveBeenCalled();
    expect(prisma.interviewScoreChange.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ scoreId: 102, criterionId: 'a', fromValue: 40, toValue: 50, panelistName: 'Member Two' }),
        expect.objectContaining({ scoreId: 102, criterionId: 'b', fromValue: 25, toValue: 30 })
      ]
    });
    // No review is started: there is none any more.
    expect(prisma.interviewRound.updateMany).not.toHaveBeenCalled();
  });

  test('only submitted marks are changed this way', async () => {
    prisma.interviewRound.findMany.mockResolvedValue([round(1, [score(2, 40, 25, { submittedAt: null })])]);
    const res = await linkCall(link.revise, 2, { body: { marks: { a: 50, b: 30 }, reason: 'Discussed the answer on budgeting again' } });
    expect(res.status).toHaveBeenCalledWith(422);
  });

  test('the secretary does not score - and is not waited for', async () => {
    prisma.interviewRound.findMany.mockResolvedValue([round(1, [])]);
    for (const fn of [link.saveMarks, link.submit, link.declareConflict]) {
      const res = await linkCall(fn, 4, { body: { marks: { a: 50, b: 30 }, reason: 'I know them' } });
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'SECRETARY_DOES_NOT_SCORE' }));
    }
    prisma.interviewRound.findMany.mockResolvedValue([round(1, [score(1, 50, 30), score(2, 40, 30), score(3, 45, 30)])]);
    const res = await linkCall(link.candidate, 4);
    const body = res.json.mock.calls[0][0];
    expect(body.scores).toBe(false);
    expect(body.panelDone).toBe(true);
    expect(body.panel.oral).toBe(75); // the secretary follows the results
  });

  test('the chair or the secretary closes the panel from their link; a member can\'t', async () => {
    const ready = [round(1, [score(1, 50, 35), score(2, 48, 34), score(3, 49, 36)], { competencyScore: 70 })];
    prisma.interviewRound.findMany.mockResolvedValue(ready);
    let res = await linkCall(link.close, 3);
    expect(res.status).toHaveBeenCalledWith(403);
    prisma.interviewRound.updateMany.mockResolvedValue({ count: 1 });
    prisma.interviewRound.findFirst.mockResolvedValue(null);
    prisma.application.findUnique.mockResolvedValue({ status: 'InterviewScheduled' });
    prisma.$transaction = jest.fn((fn) => fn(prisma));
    res = await linkCall(link.close, 4);
    expect(res.status).not.toHaveBeenCalled();
    expect(prisma.interviewPanel.updateMany).toHaveBeenCalledWith({ where: { id: 9, status: 'Scoring' }, data: expect.objectContaining({ status: 'Closed', closedById: null }) });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'Interview panel closed by Secretary Four (secretary)' }) });
  });

  test('closing from a link never discards marks saved but not submitted', async () => {
    prisma.interviewRound.findMany.mockResolvedValue([round(1, [score(1, 50, 35), score(2, 48, 34), score(3, 10, 10, { submittedAt: null })], { competencyScore: 70 })]);
    const res = await linkCall(link.close, 1, { body: { force: true } });
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'SCORES_NOT_SUBMITTED', error: expect.stringMatching(/ask HR to close the panel/) }));
  });

  test('a link stops working once the panel closes', async () => {
    prisma.interviewPanelist.findUnique.mockResolvedValue(asPanelist(1, { panel: panel({ status: 'Closed' }) }));
    const res = await linkCall(link.view, 1);
    expect(res.status).toHaveBeenCalledWith(410);
  });
});

describe('UAT, 14 Dec 2026: the secretary prepares the score sheet, the chair opens scoring', () => {
  const asPanelist = (p, extra = {}) => ({ ...PANELISTS[p - 1], panel: panel({ status: 'Setup' }), ...extra });
  const linkCall = (fn, p, req = {}) => call(fn, { params: { token: `t${p}` }, ...req });
  const setupWith = (over) => (p) => prisma.interviewPanelist.findUnique.mockResolvedValue(asPanelist(p, { panel: panel({ status: 'Setup', ...over }) }));

  test('before scoring, only the chair\'s and secretary\'s links work, once the DHRA has approved the panel', async () => {
    setupWith({})(2);
    let res = await linkCall(link.view, 2);
    expect(res.status).toHaveBeenCalledWith(410);
    setupWith({ nominationStatus: 'Submitted' })(4);
    res = await linkCall(link.view, 4);
    expect(res.status).toHaveBeenCalledWith(410);
    setupWith({})(4);
    res = await linkCall(link.view, 4);
    expect(res.json.mock.calls[0][0]).toEqual(expect.objectContaining({ stage: 'Setup', setup: expect.objectContaining({ canEditSheet: true, canOpen: false }) }));
    expect(prisma.interviewRound.updateMany).not.toHaveBeenCalled(); // no rounds taken on before scoring opens
  });

  test('the secretary edits and locks the score sheet; the chair can\'t edit it while there is a secretary', async () => {
    setupWith({})(1);
    const assessments = [{ id: 'psy', label: 'Psychometric test', weight: 20 }];
    let res = await linkCall(link.updateSheet, 1, { body: { assessments } });
    expect(res.status).toHaveBeenCalledWith(403);
    setupWith({})(4);
    res = await linkCall(link.updateSheet, 4, { body: { assessments } });
    expect(prisma.interviewPanel.update).toHaveBeenCalledWith(expect.objectContaining({ data: { assessments, competencyWeight: 20 } }));
    prisma.interviewPanel.updateMany.mockResolvedValue({ count: 1 });
    res = await linkCall(link.lockSheet, 4);
    expect(prisma.interviewPanel.updateMany).toHaveBeenCalledWith({
      where: { id: 9, status: 'Setup', sheetLockedAt: null }, data: { sheetLockedAt: expect.any(Date), sheetLockedBy: 'Secretary Four (secretary)' }
    });
    setupWith({ sheetLockedAt: new Date(), sheetLockedBy: 'Secretary Four (secretary)' })(4);
    res = await linkCall(link.updateSheet, 4, { body: { assessments } });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'SHEET_LOCKED' }));
  });

  test('scoring opens only once the sheet is locked; the chair opens it from their link', async () => {
    prisma.interviewPanel.findUnique.mockResolvedValue(panel({ status: 'Setup' }));
    let res = await call(hr.openScoring, { user: hro });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'SHEET_NOT_LOCKED' }));
    setupWith({ sheetLockedAt: new Date() })(4);
    res = await linkCall(link.openScoring, 4); // the secretary locks, the chair opens
    expect(res.status).toHaveBeenCalledWith(403);
    setupWith({ sheetLockedAt: new Date() })(1);
    prisma.interviewPanel.updateMany.mockResolvedValue({ count: 1 });
    res = await linkCall(link.openScoring, 1);
    expect(prisma.interviewPanel.updateMany).toHaveBeenCalledWith({ where: { id: 9, status: 'Setup' }, data: expect.objectContaining({ status: 'Scoring', scoringOpenedById: null }) });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'Interview panel scoring opened by Chair Person (chair)' }) });
  });
});

describe('a place handed over (17 Dec 2026)', () => {
  // Member Three handed over to Member Five after scoring Candidate 1.
  const ALL = [
    ...PANELISTS.filter((p) => p.id !== 3),
    { ...PANELISTS[2], replacedAt: new Date('2026-12-17T08:00:00Z'), replacedById: 5 },
    { id: 5, name: 'Member Five', email: 'five@caa.co.ug', isChair: false, isSecretary: false, token: 't5', replacesId: 3 }
  ];
  const asLink = (token) => {
    const row = ALL.find((p) => p.token === token);
    prisma.interviewPanelist.findUnique.mockResolvedValue({ ...row, panel: panel({ panelists: ALL }) });
  };
  beforeEach(() => {
    prisma.interviewRound.findMany.mockResolvedValue([
      round(1, [score(1, 50, 30), score(2, 40, 30), score(3, 45, 30)]),
      round(2, [score(1, 50, 30), score(2, 40, 30)])
    ]);
  });

  test('the link of who handed over is closed while scoring runs', async () => {
    asLink('t3');
    const res = mockRes();
    await link.view({ params: { token: 't3' } }, res);
    expect(res.status).toHaveBeenCalledWith(410);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'SEAT_HANDED_OVER' }));
  });

  test('marks submitted before the handover count in the seat - the candidate is fully scored', async () => {
    asLink('t5');
    const res = mockRes();
    await link.view({ params: { token: 't5' } }, res);
    const body = res.json.mock.calls[0][0];
    expect(body.panelists.map((p) => p.name)).not.toContain('Member Three');
    const [one, two] = body.candidates;
    expect(one).toMatchObject({ state: 'submitted', panelDone: true, scored: 3, scorers: 3 });
    expect(two).toMatchObject({ state: 'notStarted', panelDone: false });
  });

  test('the substitute sees the predecessor\'s total only once the whole panel has scored', async () => {
    prisma.interviewRound.findMany.mockResolvedValue([
      round(1, [score(1, 50, 30), score(2, 40, 30), score(3, 45, 30)]),
      round(2, [score(3, 45, 25)])
    ]);
    asLink('t5');
    const res = mockRes();
    await link.view({ params: { token: 't5' } }, res);
    const [one, two] = res.json.mock.calls[0][0].candidates;
    expect(one).toMatchObject({ state: 'submitted', panelDone: true, myTotal: 75 });
    expect(two).toMatchObject({ state: 'submitted', panelDone: false, myTotal: null });
  });

  test('the substitute can\'t score again what was submitted for the seat', async () => {
    asLink('t5');
    const res = mockRes();
    await link.submit({ params: { token: 't5', roundId: '1' }, body: { marks: { a: 10, b: 10 } } }, res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'SEAT_ALREADY_SCORED' }));
    expect(prisma.interviewScore.upsert).not.toHaveBeenCalled();
  });

  test('HR sees the panelist who handed over beside the panel, without their link', async () => {
    prisma.vacancy.findUnique.mockResolvedValue(VACANCY);
    prisma.interviewPanel.findUnique.mockResolvedValue(panel({ panelists: ALL }));
    prisma.seatHandover.findMany.mockResolvedValue([]);
    const res = mockRes();
    await hr.get({ params, user: hro }, res);
    const { panel: shown } = res.json.mock.calls[0][0];
    expect(shown.panelists.map((p) => p.id)).toEqual([1, 2, 4, 5]);
    expect(shown.formerPanelists).toEqual([expect.objectContaining({ id: 3, name: 'Member Three', replacedById: 5, scored: 1 })]);
    expect(shown.formerPanelists[0].token).toBeUndefined();
    expect(shown.handovers).toEqual([]);
  });
});
