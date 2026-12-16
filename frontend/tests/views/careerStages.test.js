import { describe, it, expect } from 'vitest';
import { nextFor, currentStage } from '../../src/views/careers/tables';

// A candidate at a cut-off stage (15 Dec 2026) sees its date and venue, and
// never the mark or the outcome.
describe('cut-off stages on the candidate pages', () => {
  const ahead = new Date(Date.now() + 3 * 86400000).toISOString();
  const app = (stages, status = 'Shortlisted') => ({ id: 1, status, vacancy: { title: 'HR Analyst' }, interviewRounds: [], selectionStages: stages });

  it('says where and when the stage they are invited to is', () => {
    const a = app([
      { id: 5, name: 'Written test', state: 'done', scheduledAt: '2026-12-01T06:00:00Z', venue: 'Training room' },
      { id: 6, name: 'Medical', state: 'invited', scheduledAt: ahead, venue: 'UCAA Clinic' }
    ]);
    expect(currentStage(a).name).toBe('Medical');
    expect(nextFor(a)).toMatch(/^Medical: .+ at UCAA Clinic$/);
  });

  it('says the results are being finalised once the stage is held', () => {
    expect(nextFor(app([{ id: 5, name: 'Written test', state: 'held', scheduledAt: '2026-12-01T06:00:00Z', venue: 'Training room' }])))
      .toBe('Written test held - the results are being finalised');
  });

  it('goes back to the usual wording when every stage is decided, or with none', () => {
    expect(nextFor(app([{ id: 5, name: 'Written test', state: 'done' }]))).toBe('HR is reviewing applications');
    expect(nextFor(app([]))).toBe('HR is reviewing applications');
    expect(currentStage({})).toBeNull();
  });
});
