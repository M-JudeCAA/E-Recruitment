jest.mock('../src/config/db', () => require('./__mocks__/db'));

const prisma = require('../src/config/db');
const documents = require('../src/services/documentService');

// The shortlisting report (UAT, 8 Dec 2026), generated from the closed
// shortlisting committee's ratings.

const E1 = { id: 'e1', kind: 'Essential', label: 'Degree in accounting', weight: 1 };
const D1 = { id: 'd1', kind: 'Desirable', label: 'CPA', weight: 1 };
const MEMBERS = [
  { id: 1, name: 'Chair Person', isChair: true, isSecretary: false, submittedAt: new Date() },
  { id: 2, name: 'Sec Retary', isChair: false, isSecretary: true, submittedAt: new Date() },
  { id: 3, name: 'Member Three', isChair: false, isSecretary: false, submittedAt: new Date(), externalReason: 'Specialist assessor' }
];
const exercise = (overrides = {}) => ({
  id: 7, vacancyId: 3, status: 'Closed', scoring: 2, criteria: [E1, D1], members: MEMBERS,
  nominationDecidedAt: new Date('2026-12-01T09:00:00Z'), ratingOpenedAt: new Date('2026-12-02T09:00:00Z'), closedAt: new Date('2026-12-05T09:00:00Z'),
  decisions: [{ applicationId: 20, criterionId: 'e1', outcome: 'NotMet', reason: 'The degree is in economics', decidedByName: 'Chair Person' }],
  ...overrides
});
// Ann: all met, CPA 5/4/3 -> 70 + 24 = 94. Bob: degree split 2-1, chair ruled not met; CPA 0s -> 0.
const assignment = (applicationId, member, e1, d1, extra = {}) => ({
  id: applicationId * 10 + member.id, applicationId, memberId: member.id, conflictAt: null, member,
  ratings: [{ criterionId: 'e1', value: e1, comment: null }, { criterionId: 'd1', value: d1, comment: null }], ...extra
});

beforeEach(() => {
  jest.clearAllMocks();
  prisma.vacancy.findUnique.mockResolvedValue({
    id: 3, jobRef: 'UCAA/ADV/EXT/007/2026', title: 'Accountant', postingType: 'External', positionsRequired: 1,
    deadline: new Date('2026-11-28T14:00:00Z'), department: { name: 'Finance', directorate: { name: 'Corporate' } }
  });
  prisma.shortlistExercise.findUnique.mockResolvedValue(exercise());
  prisma.shortlistAssignment.findMany.mockResolvedValue([
    assignment(10, MEMBERS[0], 2, 5), assignment(10, MEMBERS[1], 2, 4), assignment(10, MEMBERS[2], 2, 3),
    assignment(20, MEMBERS[0], 0, 0), assignment(20, MEMBERS[1], 2, 0), assignment(20, MEMBERS[2], 0, 0, { conflictAt: null })
  ]);
  prisma.application.findMany.mockImplementation(({ where }) => Promise.resolve(where.id
    ? [{ id: 10, status: 'ShortlistProposed', candidate: { fullName: 'Ann Strong', workExperience: [] } }, { id: 20, status: 'UnderReview', candidate: { fullName: 'Bob Weak', workExperience: [] } }]
    : [{ id: 10, committeeRank: 1, candidate: { fullName: 'Ann Strong' } }]));
  prisma.application.count.mockResolvedValue(9);
  prisma.shortlistRatingChange.findMany.mockResolvedValue([
    { criterionId: 'e1', fromValue: 2, toValue: 0, reason: 'Checked the transcript again', memberName: 'Sec Retary', assignment: { applicationId: 20, memberId: 2 } }
  ]);
  prisma.documentTemplate.findUnique.mockResolvedValue(null);
});

test('is ready only once the committee has closed', async () => {
  prisma.shortlistExercise.findUnique.mockResolvedValue(exercise({ status: 'Moderation' }));
  await expect(documents.shortlistingReport(3)).rejects.toMatchObject({ status: 422 });
});

test('reports the committee, the criteria, each applicant\'s points and the recommendation', async () => {
  const { title, html } = await documents.shortlistingReport(3);
  expect(title).toBe('Shortlisting report - UCAA/ADV/EXT/007/2026');
  expect(html).toContain('SHORTLISTING REPORT FOR THE POSITION OF Accountant');
  expect(html).toContain('9 application(s) were received');
  // The committee with roles; an outsider marked.
  expect(html).toMatch(/Chair Person<\/td><td>Chairperson/);
  expect(html).toMatch(/Sec Retary<\/td><td>Secretary/);
  expect(html).toContain('Member Three (from outside UCAA)');
  // Criteria with their points (70 for the one essential, 30 for the one desirable).
  expect(html).toMatch(/Degree in accounting<\/td><td>Essential<\/td><td>70/);
  expect(html).toMatch(/CPA<\/td><td>Desirable<\/td><td>30/);
  // Results: Ann 70 + 24 = 94, passed; Bob failed on the chair's ruling.
  expect(html).toMatch(/<td>1<\/td><td>Ann Strong<\/td><td>70<\/td><td>24<\/td><td><strong>94<\/strong><\/td><td>Passed/);
  expect(html).toMatch(/Bob Weak<\/td><td>0<\/td><td>0<\/td><td><strong>0<\/strong><\/td><td>Not successful \(chair ruled\)/);
  // The criterion matrix, the joint review and the recommendation.
  expect(html).toMatch(/Ann Strong<\/td><td>Met<\/td><td>4<\/td>/);
  expect(html).toContain('Sec Retary changed their rating of Bob Weak on "Degree in accounting" from Met to Not met: Checked the transcript again');
  expect(html).toContain('The chair (Chair Person) ruled "Degree in accounting" not met for Bob Weak: The degree is in economics');
  expect(html).toMatch(/be invited for interview \(the proposed interview shortlist, for EXCO(&#39;|')s decision\): Ann Strong \(rank 1\)/);
  expect(html).toContain('1 of the 2 applicant(s) assessed scored 70 points or more');
});

test('an exercise scored before 3 Dec 2026 shows its band and score', async () => {
  prisma.shortlistExercise.findUnique.mockResolvedValue(exercise({ scoring: 1, decisions: [] }));
  const { html } = await documents.shortlistingReport(3);
  expect(html).toContain('<th>Score</th>');
  expect(html).not.toContain('Essential (of 70)');
});
