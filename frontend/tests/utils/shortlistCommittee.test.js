import { describe, expect, test } from 'vitest';
import { sheetPoints, ratingLabel, essentialOptions, desirableValues, formatPoints } from '../../src/utils/shortlistCommittee';

// Mirrors backend shortlistCommitteeService.sheetPoints - the worked example
// agreed with HR (3 Dec 2026).
describe('what each criterion is worth (scoring 2)', () => {
  const SHEET = [
    { id: 'deg', kind: 'Essential', label: 'Degree in Accounting', weight: 2 },
    { id: 'exp', kind: 'Essential', label: '5 years experience', weight: 1 },
    { id: 'cpa', kind: 'Essential', label: 'CPA', weight: 1 },
    { id: 'mas', kind: 'Desirable', label: 'Masters', weight: 2 },
    { id: 'pub', kind: 'Desirable', label: 'Public sector', weight: 1 }
  ];

  test('its weight\'s share of 70 (essential) or 30 (desirable)', () => {
    expect(sheetPoints(SHEET).points).toEqual({ deg: 35, exp: 17.5, cpa: 17.5, mas: 20, pub: 10 });
  });

  test('an essential criterion worth more than 30 must be met; the rest can be made up', () => {
    const { mustMeet, canMiss } = sheetPoints(SHEET);
    expect(mustMeet).toEqual(['deg']);
    expect(canMiss).toEqual(['exp', 'cpa']);
  });

  test('equal weights split evenly; criteria not yet saved are keyed by position', () => {
    const { points } = sheetPoints([{ kind: 'Essential', weight: 1 }, { kind: 'Essential', weight: 1 }, { kind: 'Essential', weight: 1 }]);
    expect(points).toEqual({ '#0': 23.3, '#1': 23.3, '#2': 23.3 });
  });
});

describe('the scales', () => {
  test('scoring 2: Met / Not met, and 0 (not held) to 5', () => {
    expect(essentialOptions().map((o) => o.label)).toEqual(['Met', 'Not met']);
    expect(desirableValues()).toEqual([0, 1, 2, 3, 4, 5]);
    expect(ratingLabel({ kind: 'Desirable' }, 0)).toBe('0 - Not held');
  });

  test('scoring 1 kept its own', () => {
    expect(essentialOptions(1).map((o) => o.label)).toEqual(['Met', 'Partly met', 'Not met']);
    expect(ratingLabel({ kind: 'Desirable' }, 5, 1)).toBe('5 - Outstanding');
  });

  test('points read cleanly', () => {
    expect(formatPoints(35)).toBe('35');
    expect(formatPoints(17.5)).toBe('17.5');
  });
});
