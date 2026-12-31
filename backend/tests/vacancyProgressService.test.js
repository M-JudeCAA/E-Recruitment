jest.mock('../src/config/db', () => require('./__mocks__/db'));
const { computeProgress } = require('../src/services/vacancyProgressService');
const { inAudience } = require('../src/services/inboxService');

const NOW = new Date('2026-10-05T09:00:00Z');
const PAST = new Date('2026-09-01T00:00:00Z');
const FUTURE = new Date('2026-10-30T00:00:00Z');
const vacancy = (over = {}) => ({ id: 1, status: 'Open', deadline: PAST, positionsRequired: 2, createdById: 7, reviewStartedAt: PAST, ...over });
const app = (over = {}) => ({ id: Math.random(), status: 'UnderReview', candidate: { fullName: 'Ann Akello' }, ...over });

beforeEach(() => jest.clearAllMocks());

describe('computeProgress', () => {
  test('a vacancy waiting for approval waits on a Principal HR Officer, Manager or Director, never its creator', () => {
    const p = computeProgress(vacancy({ status: 'PendingApproval', deadline: FUTURE }), {}, NOW);
    expect(p.stage.label).toBe('Pending approval');
    expect(p.stepIndex).toBe(0);
    expect(p.next).toMatchObject({ kind: 'approveVacancy', role: 'Principal_HR_Officer', upTo: 'Director', tab: 'overview', excludeStaffIds: [7] });
    expect(p.steps[0].state).toBe('now');
  });

  test('while advertised, nobody on staff has a step unless the committee waits for the DHRA', () => {
    const open = computeProgress(vacancy({ deadline: FUTURE }), { applications: [app({ status: 'Submitted' })] }, NOW);
    expect(open.stage.label).toBe('Advertised');
    expect(open.next.role).toBeNull();
    expect(open.steps[1]).toMatchObject({ state: 'now', detail: '1' });

    const waiting = computeProgress(vacancy({ deadline: FUTURE }), { exercise: { status: 'Setup', nominationStatus: 'Submitted', nominationSubmittedById: 3 } }, NOW);
    expect(waiting.next).toMatchObject({ kind: 'approveCommittee', role: 'Director', excludeStaffIds: [3] });
  });

  test('after the deadline with unscreened applications, a Senior HR Officer begins review', () => {
    const p = computeProgress(vacancy({ reviewStartedAt: null }), { applications: [app({ status: 'Submitted' })] }, NOW);
    expect(p.next).toMatchObject({ kind: 'beginReview', role: 'Senior_HR_Officer', tab: 'committee' });
  });

  test('a proposed shortlist waits on a Principal HR Officer who did not propose it', () => {
    const p = computeProgress(vacancy(), { applications: [app({ status: 'ShortlistProposed', shortlistProposedById: 4 })] }, NOW);
    expect(p.stage.label).toBe('Shortlist for approval');
    expect(p.next).toMatchObject({ kind: 'approveShortlist', role: 'Principal_HR_Officer', excludeStaffIds: [4] });
  });

  test('shortlisted candidates without EXCO approval sit at the EXCO step', () => {
    const p = computeProgress(vacancy(), { applications: [app({ status: 'Shortlisted', excoApprovalId: null })] }, NOW);
    expect(p.stepIndex).toBe(3);
    expect(p.next.kind).toBe('attachExco');
  });

  // 15 Dec 2026: committee -> DHRA/EXCO -> panel -> bookings.
  test('a closed committee waits for a Principal HR Officer or Manager to send its passes to the DHRA', () => {
    const p = computeProgress(vacancy(), {
      exercise: { status: 'Closed', nominationStatus: 'Approved' },
      applications: [app({ committeeBand: 'Passed' }), app({ committeeBand: 'Failed' })]
    }, NOW);
    expect(p.next).toMatchObject({ kind: 'sendShortlist', role: 'Principal_HR_Officer' });
    expect(p.next.text).toContain('1 applicant passed');
  });

  test('after EXCO approves the shortlist the interview panel comes before any booking', () => {
    const shortlisted = [app({ status: 'Shortlisted', excoApprovalId: 9 })];
    expect(computeProgress(vacancy(), { applications: shortlisted }, NOW).next.kind).toBe('panelSetup');
    expect(computeProgress(vacancy(), { applications: shortlisted, panel: { status: 'Setup', nominationStatus: 'Submitted' } }, NOW).next)
      .toMatchObject({ kind: 'approvePanel', role: null });
    expect(computeProgress(vacancy(), { applications: shortlisted, panel: { status: 'Setup', nominationStatus: 'Returned' } }, NOW).next.kind).toBe('revisePanel');
    expect(computeProgress(vacancy(), { applications: shortlisted, panel: { status: 'Setup', nominationStatus: 'Approved' } }, NOW).next.kind).toBe('scheduleInterviews');
  });

  test('cut-off stages come between EXCO’s approval and the interviews, one at a time (15 Dec 2026)', () => {
    const shortlisted = [app({ status: 'Shortlisted', excoApprovalId: 9 })];
    const stages = (s1, s2) => [
      { id: 1, name: 'Written test', position: 1, status: s1, recordedBy: 'HR', assessorCount: 0 },
      { id: 2, name: 'Medical', position: 2, status: s2, recordedBy: 'Panel', assessorCount: 0 }
    ];
    let p = computeProgress(vacancy(), { applications: shortlisted, stages: stages('Setup', 'Setup') }, NOW);
    expect(p.next).toMatchObject({ kind: 'stageInvite', role: 'Senior_HR_Officer', stageId: 1 });
    expect(p.stage.label).toBe('Cut-off stages · Written test');
    expect(p.steps.map((s) => s.key)).toEqual(['approval', 'advertised', 'committee', 'exco', 'stages', 'interviews', 'merit', 'offers', 'hired']);
    expect(p.steps.find((s) => s.key === 'stages')).toMatchObject({ state: 'now', detail: '0/2' });
    expect(p.steps.find((s) => s.key === 'interviews').state).toBe('todo');
    expect(computeProgress(vacancy(), { applications: shortlisted, stages: stages('Recording', 'Setup') }, NOW).next).toMatchObject({ kind: 'stageResults', role: 'HR_Officer' });
    expect(computeProgress(vacancy(), { applications: shortlisted, stages: stages('Closed', 'Setup') }, NOW).next.kind).toBe('stageExco');
    p = computeProgress(vacancy(), { applications: shortlisted, stages: stages('Decided', 'Setup') }, NOW);
    expect(p.next.text).toMatch(/Add the assessors for the Medical/);
    p = computeProgress(vacancy(), { applications: shortlisted, stages: stages('Decided', 'Decided') }, NOW);
    expect(p.next.kind).toBe('panelSetup');
    expect(p.steps.find((s) => s.key === 'stages')).toMatchObject({ state: 'done', detail: '2/2' });
  });

  test('a vacancy that booked interviews before the panel rule keeps booking without one', () => {
    const apps = [app({ status: 'Shortlisted', excoApprovalId: 9 }), app({ status: 'Interviewed', hasRounds: true })];
    expect(computeProgress(vacancy(), { applications: apps }, NOW).next.kind).toBe('scheduleInterviews');
  });

  test('interviews held without results put recording them first', () => {
    const p = computeProgress(vacancy(), { applications: [app({ status: 'InterviewScheduled' })], resultsDue: 2 }, NOW);
    expect(p.stage.label).toBe('Interviews');
    expect(p.next).toMatchObject({ kind: 'recordResults', role: 'HR_Officer' });
  });

  test('offers: a recommended offer waits for a Manager to check it, then a Director to approve it, then a primary with no offer is drafted', () => {
    const offered = (offer) => computeProgress(vacancy(), {
      applications: [app({ status: 'Offered', meritStatus: 'Approved', meritListStatus: 'Primary', offer: { status: 'Recommended', recommendedById: 9, ...offer } })]
    }, NOW);
    const recommended = offered({});
    expect(recommended.stage.label).toBe('Offers · 0 of 2 accepted');
    expect(recommended.next).toMatchObject({ kind: 'checkOffer', role: 'Manager', upTo: 'Manager', excludeStaffIds: [9] });
    expect(offered({ checkedById: 4, checkedAt: NOW }).next).toMatchObject({ kind: 'approveOffer', role: 'Director', excludeStaffIds: [9, 4] });

    const draft = computeProgress(vacancy(), {
      applications: [
        app({ status: 'Offered', offer: { status: 'Declined' } }),
        app({ status: 'Interviewed', meritStatus: 'Approved', meritListStatus: 'Primary', candidate: { fullName: 'Kenneth Ssali' } })
      ]
    }, NOW);
    expect(draft.next).toMatchObject({ kind: 'draftOffer', role: 'Principal_HR_Officer' });
    expect(draft.next.text).toMatch(/Kenneth Ssali/);
    expect(draft.waitingOn).toBe('Principal HR Officer · record offer');
  });

  test('a filled vacancy asks for the accepted candidates to be marked hired', () => {
    const p = computeProgress(vacancy({ status: 'Filled', positionsRequired: 1 }), {
      applications: [app({ status: 'Offered', offer: { status: 'Accepted' }, hire: null })]
    }, NOW);
    expect(p.steps.slice(0, 7).every((s) => s.state === 'done')).toBe(true);
    expect(p.steps[7]).toMatchObject({ state: 'now', detail: '0/1' });
    expect(p.next.kind).toBe('markHired');
  });

  test('closed and rejected vacancies have no next step', () => {
    expect(computeProgress(vacancy({ status: 'Closed' }), {}, NOW).next).toBeNull();
    expect(computeProgress(vacancy({ status: 'Rejected' }), {}, NOW).stage.tone).toBe('bad');
  });
});

describe('inbox audience', () => {
  test('a step shows to its tier and the tier above, and Manager steps to Directors too', () => {
    expect(inAudience('Senior_HR_Officer', 2)).toBe(true);
    expect(inAudience('Senior_HR_Officer', 3)).toBe(true);
    expect(inAudience('Senior_HR_Officer', 4)).toBe(false);
    expect(inAudience('Senior_HR_Officer', 1)).toBe(false);
    expect(inAudience('Manager', 5)).toBe(true);
    expect(inAudience('Director', 4)).toBe(false);
    expect(inAudience(null, 5)).toBe(false);
  });
});
