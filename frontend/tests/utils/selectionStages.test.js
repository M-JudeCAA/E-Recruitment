import { describe, it, expect } from 'vitest';
import { outcomes, ruleText, stageProblem, readMark, hasResult, resultText } from '../../src/utils/selectionStages';

// Mirrors backend tests/selectionStageService.test.js.
describe('cut-off stage rules', () => {
  const rows = [
    { applicationId: 1, mark: 80 }, { applicationId: 2, mark: 60 }, { applicationId: 3, mark: 60 },
    { applicationId: 4, mark: 40 }, { applicationId: 5, absent: true }
  ];

  it('passes everyone at or above the pass mark; absent fails', () => {
    const { result, ranks } = outcomes({ kind: 'Scored', rule: 'PassMark', passMark: 60 }, rows);
    expect([...result.values()]).toEqual(['Pass', 'Pass', 'Pass', 'Fail', 'Fail']);
    expect(ranks.get(2)).toBe(2);
    expect(ranks.get(3)).toBe(2);
    expect(ranks.get(4)).toBe(4);
  });

  it('passes the top N, and everyone tied at the line', () => {
    const { result } = outcomes({ kind: 'Scored', rule: 'TopN', topN: 2 }, rows);
    expect(result.get(3)).toBe('Pass');
    expect(result.get(4)).toBe('Fail');
  });

  it('passes only the fit at a fit / unfit stage', () => {
    const { result } = outcomes({ kind: 'FitUnfit' }, [{ applicationId: 1, fit: true }, { applicationId: 2, fit: false }, { applicationId: 3, fit: true, absent: true }]);
    expect([...result.values()]).toEqual(['Pass', 'Fail', 'Fail']);
  });

  it('words the rule and the result', () => {
    expect(ruleText({ kind: 'Scored', rule: 'PassMark', passMark: 60 })).toBe('Pass mark 60 out of 100');
    expect(ruleText({ kind: 'Scored', rule: 'TopN', topN: 5 })).toMatch(/top 5/);
    expect(ruleText({ kind: 'FitUnfit' })).toMatch(/fit/i);
    expect(resultText({ kind: 'FitUnfit' }, { fit: false })).toBe('Unfit');
    expect(resultText({ kind: 'Scored' }, { absent: true })).toBe('Absent');
  });

  it('checks a set-up and a mark', () => {
    expect(stageProblem({ name: 'W' })).toMatch(/name/);
    expect(stageProblem({ name: 'Written test', rule: 'PassMark', passMark: '0' })).toMatch(/pass mark/);
    expect(stageProblem({ name: 'Written test', rule: 'TopN', topN: '3' })).toBe('');
    expect(stageProblem({ name: 'Medical', kind: 'FitUnfit' })).toBe('');
    expect(readMark('72.46')).toBe(72.5);
    expect(readMark('101')).toBeNull();
    expect(hasResult({ kind: 'Scored' }, { mark: null })).toBe(false);
  });
});
