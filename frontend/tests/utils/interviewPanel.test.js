import { describe, expect, test } from 'vitest';
import { validMark, totalOf, complete, sheetTotal, finalScore, formatScore } from '../../src/utils/interviewPanel';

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

  test('the final score weighs oral and competency', () => {
    expect(finalScore(79, 60, 30)).toBe(73.3);
    expect(finalScore(79, null, 30)).toBeNull();
    expect(finalScore(79, null, 0)).toBe(79);
    expect(formatScore(73.25)).toBe('73.3');
    expect(formatScore(null)).toBe('-');
  });
});
