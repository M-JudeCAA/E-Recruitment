jest.mock('../src/config/db', () => require('./__mocks__/db'));

const prisma = require('../src/config/db');
const documents = require('../src/services/documentService');

// The oral interview report lists each change of marks made at the panel's
// review under the candidate (15 Dec 2026).

const SHEET = [{ id: 'a', label: 'Knowledge', maxMarks: 60 }, { id: 'b', label: 'Communication', maxMarks: 40 }];
const PANELISTS = [
  { id: 1, name: 'Chair Person', isChair: true, isSecretary: false },
  { id: 2, name: 'Sec Retary', isChair: false, isSecretary: true }
];
const at = new Date('2026-12-09T10:00:00Z');

beforeEach(() => {
  jest.clearAllMocks();
  prisma.vacancy.findUnique.mockResolvedValue({
    id: 3, jobRef: 'UCAA/ADV/EXT/007/2026', title: 'Accountant', postingType: 'External', positionsRequired: 1,
    department: { name: 'Finance', directorate: { name: 'Corporate' } }
  });
  prisma.interviewPanel.findUnique.mockResolvedValue({
    id: 9, vacancyId: 3, status: 'Closed', criteria: SHEET, competencyWeight: 0, panelists: PANELISTS, closedAt: at
  });
  prisma.interviewRound.findMany.mockResolvedValue([{
    id: 1, applicationId: 10, status: 'Completed', score: 82.5, oralScore: 82.5, recommendation: 'Shortlist', scheduledDate: at,
    panelReviewNote: 'The panel agreed the result', panelReviewedBy: 'Chair Person', panelReviewedAt: at,
    application: { candidateId: 100, candidate: { fullName: 'Ann Strong' } },
    panelScores: [
      { panelistId: 1, marks: { a: 50, b: 35 }, submittedAt: at, conflictAt: null, changes: [] },
      {
        panelistId: 2, marks: { a: 45, b: 35 }, submittedAt: at, conflictAt: null,
        changes: [
          { criterionId: 'a', fromValue: 35, toValue: 45, reason: 'Heard the budgeting answer again', changedAt: at },
          { criterionId: 'b', fromValue: 30, toValue: 35, reason: 'Heard the budgeting answer again', changedAt: at }
        ]
      }
    ]
  }]);
  prisma.shortlistExercise.findUnique.mockResolvedValue(null);
  prisma.excoShortlistApproval.findFirst.mockResolvedValue(null);
});

test('a reviewed candidate shows who changed their total, from what to what, and why', async () => {
  const { html } = await documents.interviewReport(3);
  expect(html).toContain('The panel agreed the result');
  expect(html).toContain('Sec Retary changed their total from 65 to 80: Heard the budgeting answer again');
  expect(html).not.toContain('Chair Person changed');
});
