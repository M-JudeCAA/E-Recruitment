jest.mock('../src/config/db', () => require('./__mocks__/db'));
jest.mock('../src/utils/mailer', () => ({ sendMail: jest.fn(() => Promise.resolve({ messageId: 'x' })) }));
jest.mock('../src/realtime/dashboardSocket', () => ({ broadcastDashboardEvent: jest.fn() }));
jest.mock('../src/services/candidateNotificationService', () => ({ notifyCandidate: jest.fn(() => Promise.resolve()) }));
jest.mock('../src/services/hiringManagerService', () => ({ notify: jest.fn(() => Promise.resolve()) }));
jest.mock('../src/services/vacancyClosureService', () => ({
  endRecruitment: jest.fn(() => Promise.resolve({ applications: [], offers: [] })), afterEnded: jest.fn(() => Promise.resolve())
}));
jest.mock('../src/services/conflictOfInterestService', () => ({
  applicantAmong: jest.fn(() => Promise.resolve(null)), conflictedVacancyIds: jest.fn(() => Promise.resolve([])), staffIdsAppliedFor: jest.fn(() => Promise.resolve([]))
}));

const fs = require('fs');
const os = require('os');
const path = require('path');
const prisma = require('../src/config/db');
const { notifyCandidate } = require('../src/services/candidateNotificationService');
const closure = require('../src/services/vacancyClosureService');
const excoDecisions = require('../src/services/excoDecisionService');
const shortlist = require('../src/controllers/excoShortlistController');
const panelHr = require('../src/controllers/interviewPanelController');
const meritList = require('../src/services/meritListService');

// EXCO's decisions on the reports (UAT, 8 Dec 2026), recorded by HR from the
// signed minute: approve, approve with changes, or reject - and what next.

function mockRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}
const signedCopy = () => {
  const file = path.join(os.tmpdir(), `exco-${Date.now()}-${Math.random()}.pdf`);
  fs.writeFileSync(file, '%PDF-1.4 signed minute');
  return { path: file, filename: path.basename(file), originalname: 'EXCO minute.pdf', size: 22, mimetype: 'application/pdf' };
};
const VACANCY = { id: 3, jobRef: 'UCAA/1', title: 'Accountant', positionsRequired: 1, status: 'Open' };
const hr = { id: 50, role: 'HR_Officer', name: 'HR' };
const awaiting = (id, name) => ({ id, candidateId: id * 10, rank: id, candidate: { fullName: name, candidateType: 'External', education: [], workExperience: [] } });

beforeEach(() => {
  jest.clearAllMocks();
  prisma.vacancy.findUnique.mockResolvedValue(VACANCY);
  prisma.$transaction = jest.fn((fn) => (typeof fn === 'function' ? fn(prisma) : Promise.all(fn)));
  prisma.staffUser.findMany.mockResolvedValue([]);
  prisma.excoDecision.findMany.mockResolvedValue([]);
});

describe('the decision as HR enters it', () => {
  test('a rejection needs EXCO’s reasons and what happens next', () => {
    expect(() => excoDecisions.parse('Shortlisting', { decision: 'Rejected', comments: 'Too few women on the list' })).toThrow(expect.objectContaining({ code: 'NEXT_STEP_REQUIRED' }));
    expect(() => excoDecisions.parse('Shortlisting', { decision: 'Rejected', nextStep: 'ReviseShortlist' })).toThrow(expect.objectContaining({ code: 'COMMENTS_REQUIRED' }));
    expect(() => excoDecisions.parse('Interview', { decision: 'Rejected', nextStep: 'ReviseShortlist', comments: 'Review the scoring' })).toThrow(/ReopenPanel or EndRecruitment/);
  });

  test('striking someone off is an approval with changes', () => {
    expect(excoDecisions.parse('Shortlisting', { struckOff: '[4]' }).decision).toBe('ApprovedWithChanges');
    expect(() => excoDecisions.parse('Shortlisting', { decision: 'Approved', struckOff: '[4]' })).toThrow(/with changes/);
  });
});

describe('the shortlisting report', () => {
  const call = async (body) => {
    const res = mockRes();
    await shortlist.attach({ user: hr, params: { id: '3' }, body, file: signedCopy(), minuteFile: signedCopy() }, res);
    return res;
  };
  // Those waiting for EXCO, and (asked with committeeBand) the applicants the committee did not pass.
  let notPassed = [];
  beforeEach(() => {
    notPassed = [];
    prisma.application.findMany.mockImplementation(({ where }) => Promise.resolve(where.committeeBand ? notPassed : [awaiting(1, 'Ann Strong'), awaiting(2, 'Bob Weak')]));
    prisma.application.updateMany.mockResolvedValue({ count: 2 });
  });

  test('rejected and sent back to HR: the shortlist is withdrawn and its applicants are under review again', async () => {
    const res = await call({ decision: 'Rejected', nextStep: 'ReviseShortlist', comments: 'Interview more candidates', excoReference: 'EXCO 9/2026' });
    expect(res.status).toHaveBeenCalledWith(201);
    expect(prisma.application.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'UnderReview', shortlistApprovedAt: null, shortlistProposedAt: null })
    }));
    expect(prisma.excoDecision.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      report: 'Shortlisting', decision: 'Rejected', nextStep: 'ReviseShortlist', comments: 'Interview more candidates', excoReference: 'EXCO 9/2026'
    }) });
    expect(notifyCandidate).not.toHaveBeenCalled();
  });

  test('rejected and the recruitment ended - but only with the advert evidence on file, and nothing recorded otherwise', async () => {
    prisma.vacancyAdvertEvidence.count.mockResolvedValue(0);
    let res = await call({ decision: 'Rejected', nextStep: 'EndRecruitment', comments: 'The post is no longer needed' });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'ADVERT_EVIDENCE_REQUIRED' }));
    expect(prisma.excoDecision.create).not.toHaveBeenCalled();
    prisma.vacancyAdvertEvidence.count.mockResolvedValue(1);
    res = await call({ decision: 'Rejected', nextStep: 'EndRecruitment', comments: 'The post is no longer needed' });
    expect(res.status).toHaveBeenCalledWith(201);
    expect(closure.endRecruitment).toHaveBeenCalledWith(VACANCY, 'Open', expect.stringContaining('EXCO rejected the shortlisting report'), 50);
  });

  describe('17 Dec 2026: the final report (required) and EXCO\'s minute (needed before the vacancy closes)', () => {
    const callWith = async (body, files) => {
      const res = mockRes();
      await shortlist.attach({ user: hr, params: { id: '3' }, body, ...files }, res);
      return res;
    };

    test('the final report HR sent to EXCO is required', async () => {
      const res = await callWith({ decision: 'Approved' }, { minuteFile: signedCopy() });
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'REPORT_REQUIRED' }));
      expect(prisma.excoDecision.create).not.toHaveBeenCalled();
    });

    test('ending the recruitment closes the vacancy, so it needs the minute', async () => {
      prisma.vacancyAdvertEvidence.count.mockResolvedValue(1);
      const res = await callWith({ decision: 'Rejected', nextStep: 'EndRecruitment', comments: 'The post is no longer needed' }, { file: signedCopy() });
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'MINUTE_REQUIRED' }));
      expect(prisma.excoDecision.create).not.toHaveBeenCalled();
    });

    test('recorded without the minute: the report is kept, the minute left to add', async () => {
      prisma.excoShortlistApproval.create.mockResolvedValue({ id: 8, documentName: 'Final report.pdf' });
      const res = await callWith({ decision: 'Approved' }, { file: { ...signedCopy(), originalname: 'Final report.pdf' } });
      expect(res.status).toHaveBeenCalledWith(201);
      const data = prisma.excoDecision.create.mock.calls[0][0].data;
      expect(data).toMatchObject({ reportName: 'Final report.pdf', reportUrl: expect.stringContaining('/api/files/'), reportHash: expect.any(String) });
      expect(data.documentUrl).toBeUndefined();
      // The approval's own copy is the final report.
      expect(prisma.excoShortlistApproval.create).toHaveBeenCalledWith({ data: expect.objectContaining({ documentName: 'Final report.pdf' }) });
    });

    test('the minute is added later, once; until then the vacancy can\'t close', async () => {
      prisma.excoDecision.findMany.mockResolvedValue([{ id: 4, report: 'Shortlisting', excoReference: 'EXCO 9/2026', documentUrl: null }]);
      expect(await excoDecisions.missingMinutes(3)).toEqual([{ id: 4, report: 'Shortlisting', label: "EXCO's decision on the shortlisting report (EXCO 9/2026)" }]);
      // A stage's decision is named by the stage.
      prisma.excoDecision.findMany.mockResolvedValueOnce([{ id: 5, report: 'Stage', stageId: 8, excoReference: null, documentUrl: null }]);
      prisma.selectionStage.findMany.mockResolvedValueOnce([{ id: 8, name: 'Written test' }]);
      expect((await excoDecisions.missingMinutes(3))[0].label).toBe("EXCO's decision on the Written test report");
      await expect(excoDecisions.assertMinutes(3)).rejects.toMatchObject({ status: 409, code: 'EXCO_MINUTE_MISSING' });

      prisma.excoDecision.findFirst.mockResolvedValue({ id: 4, vacancyId: 3, report: 'Shortlisting', documentUrl: null });
      prisma.excoDecision.updateMany.mockResolvedValue({ count: 1 });
      prisma.excoDecision.findUnique.mockResolvedValue({ id: 4, documentName: 'EXCO minute.pdf' });
      await excoDecisions.addMinute({ user: hr, minuteFile: signedCopy() }, 3, 4);
      expect(prisma.excoDecision.updateMany).toHaveBeenCalledWith({
        where: { id: 4, documentUrl: null },
        data: expect.objectContaining({ documentName: 'EXCO minute.pdf', minuteAddedById: 50 })
      });
      prisma.excoDecision.findFirst.mockResolvedValue({ id: 4, vacancyId: 3, report: 'Shortlisting', documentUrl: '/api/files/m.pdf' });
      await expect(excoDecisions.addMinute({ user: hr, minuteFile: signedCopy() }, 3, 4)).rejects.toMatchObject({ status: 409, code: 'MINUTE_ATTACHED' });
    });
  });

  test('approved with changes: the struck-off candidate is rejected, the thank-you held until the vacancy is filled or closed', async () => {
    prisma.excoShortlistApproval.create.mockResolvedValue({ id: 8, documentName: 'EXCO minute.pdf' });
    prisma.application.updateMany.mockResolvedValue({ count: 1 });
    const res = await call({ struckOff: '[2]', excoReference: 'EXCO 10/2026' });
    expect(res.status).toHaveBeenCalledWith(201);
    expect(prisma.application.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'Rejected', rejectionReason: 'Your application was not successful on this occasion.', regretHeldAt: expect.any(Date) })
    }));
    expect(notifyCandidate).not.toHaveBeenCalledWith(20, expect.anything(), expect.anything());
    expect(prisma.excoDecision.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      decision: 'ApprovedWithChanges', excoShortlistApprovalId: 8, changes: { struckOff: [{ applicationId: 2, candidateName: 'Bob Weak' }] }
    }) });
  });

  test('approved: applicants the committee did not pass are rejected too, their thank-you held', async () => {
    notPassed = [{ id: 7, status: 'UnderReview', candidateId: 70 }];
    prisma.excoShortlistApproval.create.mockResolvedValue({ id: 9, documentName: 'EXCO minute.pdf' });
    // Both shortlisted linked to the approval; then the one applicant thanked.
    prisma.application.updateMany.mockImplementation(({ where }) => Promise.resolve({ count: typeof where.id === 'number' ? 1 : 2 }));
    const res = await call({ decision: 'Approved' });
    expect(res.status).toHaveBeenCalledWith(201);
    expect(prisma.application.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { vacancyId: 3, status: { in: ['Submitted', 'UnderReview'] }, committeeBand: { in: ['Failed', 'NotQualified'] } }
    }));
    expect(prisma.application.updateMany).toHaveBeenCalledWith({
      where: { id: 7, status: 'UnderReview' },
      data: expect.objectContaining({ status: 'Rejected', rejectedById: 50, statusBeforeRejection: 'UnderReview', regretHeldAt: expect.any(Date) })
    });
    expect(notifyCandidate).not.toHaveBeenCalledWith(70, expect.anything(), expect.anything());
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ notPassedRejected: 1 }));
  });

  test('rejected: nobody in the pool is told anything', async () => {
    notPassed = [{ id: 7, status: 'UnderReview', candidateId: 70 }];
    await call({ decision: 'Rejected', nextStep: 'ReviseShortlist', comments: 'Interview more candidates' });
    expect(notifyCandidate).not.toHaveBeenCalled();
  });
});

describe('the interview report', () => {
  const PANELISTS = [{ id: 1, name: 'Chair', email: 'c@caa.co.ug', isChair: true, token: 't1' }];
  const round = (id, score, status = 'Interviewed') => ({
    id, applicationId: id * 10, roundNumber: 1, status: 'Completed', score, recommendation: score >= 70 ? 'Shortlist' : 'Reject',
    application: { id: id * 10, status, candidateId: id * 100, candidate: { fullName: `Candidate ${id}`, candidateType: 'External' } }, panelScores: []
  });
  const panel = (extra = {}) => ({ id: 9, vacancyId: 3, status: 'Closed', criteria: [], competencyWeight: 30, panelists: PANELISTS, excoDocumentUrl: null, ...extra });
  const call = async (body) => {
    const res = mockRes();
    await panelHr.decideExco({ user: hr, params: { vacancyId: '3' }, body, file: signedCopy(), minuteFile: signedCopy(), method: 'POST', originalUrl: '/x', headers: {} }, res);
    return res;
  };
  beforeEach(() => {
    prisma.interviewPanel.findUnique.mockResolvedValue(panel());
    prisma.interviewPanel.updateMany.mockResolvedValue({ count: 1 });
    prisma.interviewRound.findMany.mockResolvedValue([round(1, 85), round(2, 80), round(3, 75)]);
  });

  test('a changed order of appointment needs EXCO’s reason', async () => {
    const res = await call({ decision: 'ApprovedWithChanges', order: '[20,10,30]' });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'REORDER_REASON_REQUIRED' }));
    expect(prisma.excoDecision.create).not.toHaveBeenCalled();
  });

  test('strike-off and reordering are recorded with the reason; the approval opens the merit list', async () => {
    prisma.application.updateMany.mockResolvedValue({ count: 1 });
    await call({ decision: 'ApprovedWithChanges', struckOff: '[30]', order: '[20,10]', reorderReason: 'Candidate 2 holds the licence the post needs', excoReference: 'EXCO 12/2026' });
    expect(prisma.interviewPanel.updateMany).toHaveBeenCalledWith({
      where: { id: 9, status: 'Closed', excoDocumentUrl: null }, data: expect.objectContaining({ excoReference: 'EXCO 12/2026' })
    });
    expect(prisma.excoDecision.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      report: 'Interview', decision: 'ApprovedWithChanges',
      changes: {
        struckOff: [{ applicationId: 30, candidateName: 'Candidate 3' }],
        reordered: [
          { applicationId: 20, candidateName: 'Candidate 2', panelRank: 2, excoRank: 1 },
          { applicationId: 10, candidateName: 'Candidate 1', panelRank: 1, excoRank: 2 }
        ],
        order: [20, 10], reorderReason: 'Candidate 2 holds the licence the post needs'
      }
    }) });
    expect(prisma.application.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'Rejected', regretHeldAt: expect.any(Date) }) }));
    expect(notifyCandidate).not.toHaveBeenCalledWith(300, expect.anything(), expect.anything());
  });

  test('rejected and sent back to the panel: scoring opens again and the panelists are told why', async () => {
    const { sendMail } = require('../src/utils/mailer');
    await call({ decision: 'Rejected', nextStep: 'ReopenPanel', comments: 'Review the marks for communication' });
    expect(prisma.interviewPanel.updateMany).toHaveBeenCalledWith({
      where: { id: 9, status: 'Closed', excoDocumentUrl: null },
      data: expect.objectContaining({ status: 'Scoring', reopenReason: 'Review the marks for communication', reopenedAt: expect.any(Date) })
    });
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ subject: expect.stringContaining('Interview panel review'), html: expect.stringContaining('Review the marks for communication') }));
  });

  test('closing a reviewed panel moves anyone whose verdict changed', async () => {
    const SHEET = [{ id: 'a', label: 'Knowledge', maxMarks: 100 }];
    const score = (pid, a) => ({ id: pid, panelistId: pid, marks: { a }, comments: {}, submittedAt: new Date(), conflictAt: null, changes: [] });
    prisma.interviewPanel.findUnique.mockResolvedValue(panel({
      status: 'Scoring', reopenedAt: new Date(), criteria: SHEET, competencyWeight: 0,
      panelists: [{ id: 1, name: 'A', isChair: true }, { id: 2, name: 'B' }]
    }));
    prisma.interviewRound.findMany.mockResolvedValue([
      { ...round(1, 80), panelScores: [score(1, 60), score(2, 64)] }, // was 80, now 62 - fails
      { ...round(2, 60, 'Rejected'), panelScores: [score(1, 75), score(2, 79)] } // was 60, now 77 - passes
    ]);
    prisma.interviewRound.updateMany.mockResolvedValue({ count: 1 });
    prisma.application.findUnique.mockImplementation(({ where }) => Promise.resolve(where.id === 10
      ? { status: 'Interviewed', rejectionReason: null }
      : { status: 'Rejected', rejectionReason: 'Not recommended following the interview panel\'s assessment.' }));
    const res = mockRes();
    await panelHr.close({ user: hr, params: { vacancyId: '3' }, body: {} }, res);
    // Now failing: stays Interviewed, told when EXCO decides on the report again.
    expect(prisma.application.update).not.toHaveBeenCalledWith(expect.objectContaining({ where: { id: 10 } }));
    expect(prisma.application.update).toHaveBeenCalledWith({ where: { id: 20 }, data: expect.objectContaining({ status: 'Interviewed', rejectionReason: null }) });
    expect(notifyCandidate).not.toHaveBeenCalledWith(100, expect.anything(), expect.anything());
    expect(notifyCandidate).toHaveBeenCalledWith(200, 'ApplicationReinstated', expect.any(String));
  });

  test('approving the report rejects those below the pass mark, the thank-you held, and sets the merit list', async () => {
    prisma.interviewRound.findMany.mockResolvedValue([round(1, 85), round(2, 55), round(3, 60, 'Rejected')]);
    prisma.application.updateMany.mockResolvedValue({ count: 1 });
    const res = await call({ decision: 'Approved', excoReference: 'EXCO 12/2026' });
    expect(res.status).toHaveBeenCalledWith(201);
    expect(prisma.application.updateMany).toHaveBeenCalledTimes(2);
    // EXCO's decision is the approved merit list (15 Dec 2026).
    expect(prisma.application.updateMany).toHaveBeenCalledWith({
      where: { id: 10, status: 'Interviewed' },
      data: expect.objectContaining({ meritRank: 1, meritListStatus: 'Primary', meritStatus: 'Approved', meritApprovedAt: expect.any(Date) })
    });
    expect(prisma.application.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [20] }, status: 'Interviewed' },
      data: expect.objectContaining({ status: 'Rejected', rejectionReason: 'Your application was not successful on this occasion.', statusBeforeRejection: 'Interviewed', regretHeldAt: expect.any(Date) })
    });
    expect(notifyCandidate).not.toHaveBeenCalled();
  });

  test('sent back to the panel: those below the pass mark are not told', async () => {
    prisma.interviewRound.findMany.mockResolvedValue([round(1, 85), round(2, 55)]);
    await call({ decision: 'Rejected', nextStep: 'ReopenPanel', comments: 'Review the marks for communication' });
    expect(prisma.application.updateMany).not.toHaveBeenCalled();
    expect(notifyCandidate).not.toHaveBeenCalled();
  });
});

test('a panel-scored vacancy’s merit list is EXCO’s decision - never proposed or approved here', async () => {
  prisma.interviewPanel.findUnique.mockResolvedValue({ status: 'Closed', excoDocumentUrl: '/api/files/x.pdf' });
  prisma.vacancy.findUnique.mockResolvedValue({ id: 3, positionsRequired: 1 });
  prisma.application.findMany.mockResolvedValue([]);
  await expect(meritList.propose(3, [10, 20], {}, 50)).rejects.toMatchObject({ code: 'MERIT_FROM_EXCO' });
  await expect(meritList.approve(3, 51, undefined)).rejects.toMatchObject({ code: 'MERIT_FROM_EXCO' });
});
