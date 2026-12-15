import { describe, expect, test } from 'vitest';
import {
  validMark, totalOf, complete, sheetTotal, overTotalAt, finalScore, formatScore, groupChanges, assessmentsProblem, finalScoreLine
} from '../../src/utils/interviewPanel';

// Mirrors backend services/interviewPanelService.js (tests/interviewPanelService.test.js).

const SHEET = [{ id: 'a', label: 'Knowledge', maxMarks: 60 }, { id: 'b', label: 'Communication', maxMarks: 40 }];

describe('interview score sheet', () => {
  test('a mark is 0 to the maximum, in half marks', () => {
    expect(validMark(SHEET[1], 40)).toBe(true);
    expect(validMark(SHEET[1], '12.5')).toBe(true);
    expect(validMark(SHEET[1], 12.3)).toBe(false);
    expect(validMark(SHEET[1], 41)).toBe(false);
    expect(validMark(SHEET[1], '')).toBe(false);
  });

  test('a total adds the valid marks', () => {
    expect(totalOf(SHEET, { a: 50, b: 30.5 })).toBe(80.5);
    expect(totalOf(SHEET, { a: 50, b: 99 })).toBe(50);
    expect(complete(SHEET, { a: 50 })).toBe(false);
    expect(complete(SHEET, { a: 50, b: 0 })).toBe(true);
  });

  test('the sheet must add up to 100', () => {
    expect(sheetTotal(SHEET)).toEqual({ total: 100, ok: true });
    expect(sheetTotal([{ maxMarks: 60 }, { maxMarks: 30 }])).toEqual({ total: 90, ok: false });
  });

  test('finds the criterion where the marks first go over 100', () => {
    expect(overTotalAt(SHEET)).toBeNull();
    expect(overTotalAt([{ maxMarks: 60 }, { maxMarks: 30 }])).toBeNull();
    expect(overTotalAt([{ maxMarks: 60 }, { maxMarks: 30 }, { maxMarks: 20 }, { maxMarks: 5 }])).toEqual({ index: 2, total: 110, allowed: 10 });
    expect(overTotalAt([{ maxMarks: 100 }, { maxMarks: '' }, { maxMarks: 1 }])).toEqual({ index: 2, total: 101, allowed: 0 });
  });

  test('the final score weighs the oral and each other assessment by its share (15 Dec 2026)', () => {
    const c30 = [{ id: 'competency', label: 'Competency assessment', weight: 30 }];
    expect(finalScore(79, { competency: 60 }, c30)).toBe(73.3);
    expect(finalScore(79, { competency: null }, c30)).toBeNull();
    expect(finalScore(79, {}, [])).toBe(79);
    const split = [{ id: 'psy', label: 'Psychometric test', weight: 20 }, { id: 'prac', label: 'Practical test', weight: 20 }];
    expect(finalScore(80, { psy: 60, prac: 90 }, split)).toBe(78);
    expect(finalScore(80, { psy: 60 }, split)).toBeNull();
    expect(finalScoreLine(split)).toBe('Final score = oral interview 60% + Psychometric test 20% + Practical test 20%.');
    expect(finalScoreLine([])).toMatch(/oral interview counts in full/);
    expect(formatScore(73.25)).toBe('73.3');
    expect(formatScore(null)).toBe('-');
  });

  test('the other assessments: named, each 1 to 50%, at most 50% together', () => {
    expect(assessmentsProblem([{ label: 'Psychometric test', weight: 20 }, { label: 'Practical', weight: 30 }])).toBe('');
    expect(assessmentsProblem([])).toBe('');
    expect(assessmentsProblem([{ label: 'A test', weight: 30 }, { label: 'B test', weight: 30 }])).toMatch(/add up to 60%/);
    expect(assessmentsProblem([{ label: '', weight: 10 }])).toMatch(/needs a name/);
    expect(assessmentsProblem([{ label: 'A test', weight: '' }])).toMatch(/1 to 50/);
    expect(assessmentsProblem([{ label: 'A test', weight: 5 }, { label: 'a test', weight: 5 }])).toMatch(/listed twice/);
  });

  test('one change of marks at the review is shown once, with its reason', () => {
    const at = '2026-12-10T13:15:00Z';
    const groups = groupChanges([
      { name: 'Robert', criterionId: 'a', from: 15, to: 18, reason: 'Under-marked', changedAt: at },
      { name: 'Robert', criterionId: 'b', from: 10, to: 12, reason: 'Under-marked', changedAt: at },
      { name: 'Esther', criterionId: 'a', from: 20, to: 21, reason: 'Agreed', changedAt: at },
      { name: 'Robert', criterionId: 'a', from: 18, to: 19, reason: 'Second look', changedAt: '2026-12-10T14:00:00Z' }
    ]);
    expect(groups.map((g) => [g.name, g.reason, g.marks.length])).toEqual([
      ['Robert', 'Under-marked', 2], ['Esther', 'Agreed', 1], ['Robert', 'Second look', 1]
    ]);
    expect(groupChanges()).toEqual([]);
  });
});
