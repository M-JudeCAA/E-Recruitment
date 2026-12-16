import { describe, expect, test } from 'vitest';
import { experienceYears, formatExperience, experienceTotal } from '../../src/utils/experienceYears';

// Mirrors backend screeningService computeExperienceYears.
describe('total years of experience', () => {
  const asOf = new Date('2026-12-07T00:00:00Z');

  test('adds the jobs up, counting overlapping time once', () => {
    const years = experienceYears([
      { startDate: '2015-01-01', endDate: '2019-12-31' },
      { startDate: '2019-06-01', endDate: '2021-01-01' }, // overlaps the first by seven months
      { startDate: '2022-01-01', endDate: null } // still in this job
    ], asOf);
    expect(years).toBeCloseTo(6.0 + 4.93, 1);
  });

  test('no dated jobs is nothing', () => {
    expect(experienceYears([], asOf)).toBe(0);
    expect(experienceTotal([{ jobTitle: 'Clerk' }], asOf)).toBe('');
  });

  test('in words, to the nearest month', () => {
    expect(formatExperience(7 + 2 / 12)).toBe('7 years 2 months');
    expect(formatExperience(1)).toBe('1 year');
    expect(formatExperience(11 / 12)).toBe('11 months');
    expect(formatExperience(0.01)).toBe('less than a month');
    expect(experienceTotal([{ startDate: '2025-12-07', endDate: '2026-12-07' }], asOf)).toBe('1 year in total');
  });
});
