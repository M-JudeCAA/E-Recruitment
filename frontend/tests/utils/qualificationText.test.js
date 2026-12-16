import { describe, expect, test } from 'vitest';
import { qualificationText } from '../../src/utils/qualificationText';

describe('qualificationText', () => {
  test('the level and the field', () => {
    expect(qualificationText({ qualificationLevel: 'Bachelors', fieldOfStudy: 'Human Resource Management' })).toBe("Bachelor's degree in Human Resource Management");
    expect(qualificationText({ qualificationLevel: 'Diploma', fieldOfStudy: 'Business Studies' })).toBe('Diploma in Business Studies');
  });

  test('a field that already names the qualification is shown on its own', () => {
    expect(qualificationText({ qualificationLevel: 'Bachelors', fieldOfStudy: 'Bachelor of Human Resource Management' })).toBe('Bachelor of Human Resource Management');
    expect(qualificationText({ qualificationLevel: 'Masters', fieldOfStudy: 'MBA' })).toBe('MBA');
    expect(qualificationText({ qualificationLevel: 'Bachelors', fieldOfStudy: 'BSc Computer Science' })).toBe('BSc Computer Science');
  });

  test('the level the candidate typed, or the level alone', () => {
    expect(qualificationText({ qualificationLevelText: 'Higher Education Certificate', fieldOfStudy: 'Accounting' })).toBe('Higher Education Certificate in Accounting');
    expect(qualificationText({ qualificationLevel: 'PhD' })).toBe('PhD');
    expect(qualificationText({ qualificationLevel: 'Bachelors', fieldOfStudy: 'Banking' })).toBe("Bachelor's degree in Banking");
  });
});
