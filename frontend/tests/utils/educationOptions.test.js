import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import {
  classesFor, classFromCgpa, countsTowardLevel, educationNeedsProof, certificationNeedsProof,
  missingProof, systemOf, examGradeError, degreeClassText
} from '../../src/utils/educationOptions';
import { studyYearsError } from '../../src/utils/profileValidation';
import { trainingKey } from '../../src/utils/entryDedup';
import { studyYears, classWords, educationDetails, qualificationText } from '../../src/utils/qualificationText';

// The same rules as backend/src/utils/educationOptions.js (and the study
// years in profileValidation.js). "Today" is 30 December 2026.
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-30T09:00:00Z')); });
afterAll(() => vi.useRealTimers());

describe('class of degree', () => {
  test('the choices follow the level', () => {
    expect(classesFor('Bachelors')).toEqual(expect.arrayContaining(['FirstClass', 'SecondUpper', 'SecondLower', 'Pass', 'Other']));
    expect(classesFor('Masters')).toContain('Distinction');
    expect(classesFor('Masters')).not.toContain('SecondUpper');
    expect(classesFor('PhD')).toEqual([]);
  });

  test('a CGPA from before becomes a class by the Ugandan bands', () => {
    expect(classFromCgpa(4.5)).toBe('FirstClass');
    expect(classFromCgpa(4.4)).toBe('FirstClass');
    expect(classFromCgpa(3.6)).toBe('SecondUpper');
    expect(classFromCgpa(2.8)).toBe('SecondLower');
    expect(classFromCgpa(2.0)).toBe('Pass');
    expect(classFromCgpa(1.9)).toBeNull();
    expect(classFromCgpa(null)).toBeNull();
  });

  test('an "Other" class is shown as typed', () => {
    expect(degreeClassText({ classOfDegree: 'Other', classOther: 'Summa cum laude' })).toBe('Summa cum laude');
    expect(classWords({ classOfDegree: 'SecondUpper' })).toBe('Second Class (Upper)');
    expect(classWords({})).toBe('');
  });
});

describe('status', () => {
  test('only a completed qualification (or one from before statuses) counts', () => {
    expect(countsTowardLevel({ status: 'Completed' })).toBe(true);
    expect(countsTowardLevel({})).toBe(true);
    expect(countsTowardLevel({ status: 'Ongoing' })).toBe(false);
    expect(countsTowardLevel({ status: 'Discontinued' })).toBe(false);
  });

  test('proof is needed while studying or while a certification is in progress', () => {
    expect(educationNeedsProof({ status: 'Ongoing' })).toBe(true);
    expect(educationNeedsProof({ status: 'Completed' })).toBe(false);
    expect(certificationNeedsProof({ status: 'InProgress' })).toBe(true);
    expect(certificationNeedsProof({ status: 'Active' })).toBe(false);
    expect(missingProof({
      education: [
        { status: 'Ongoing', qualificationLevel: 'Masters', fieldOfStudy: 'Aviation Management' },
        { status: 'Ongoing', qualificationLevel: 'Diploma', proofUrl: '/api/files/x.pdf' }
      ],
      certificates: [{ name: 'ACCA', status: 'InProgress' }]
    })).toEqual([
      "Master's degree in Aviation Management (still studying) - a testimonial or admission letter",
      'ACCA (in progress) - proof that it is under way'
    ]);
  });
});

describe('study years', () => {
  test('a year started in the future, or a completion before it, is refused', () => {
    expect(studyYearsError({ yearStarted: 2027 })).toMatch(/future/);
    expect(studyYearsError({ yearStarted: 2019, yearCompleted: 2018, status: 'Completed' })).toMatch(/before the year started/);
    expect(studyYearsError({ yearStarted: 2015, yearCompleted: 2019, status: 'Completed' })).toBeNull();
  });

  test('a completion ahead is an expected one, only while still studying', () => {
    expect(studyYearsError({ yearStarted: 2025, yearCompleted: 2028, status: 'Ongoing' })).toBeNull();
    expect(studyYearsError({ yearStarted: 2025, yearCompleted: 2040, status: 'Ongoing' })).toMatch(/ten years/);
    expect(studyYearsError({ yearStarted: 2025, yearCompleted: 2028, status: 'Completed' })).toMatch(/choose Ongoing/);
  });

  test('in words', () => {
    expect(studyYears({ yearStarted: 2015, yearCompleted: 2019, status: 'Completed' })).toBe('2015 – 2019');
    expect(studyYears({ yearStarted: 2025, yearCompleted: 2027, status: 'Ongoing' })).toBe('still studying, since 2025, expected 2027');
    expect(studyYears({ yearStarted: 2015, yearCompleted: 2017, status: 'Discontinued' })).toBe('2015 – 2017, discontinued');
    expect(studyYears({ yearCompleted: 2010 })).toBe('2010');
    expect(educationDetails({ institution: 'Makerere University', yearStarted: 2015, yearCompleted: 2019, status: 'Completed', classOfDegree: 'SecondUpper' }))
      .toBe('Makerere University · 2015 – 2019 · Second Class (Upper)');
  });

  test('a qualification the candidate named themselves', () => {
    expect(qualificationText({ qualificationLevel: 'Diploma', qualificationOther: 'Higher National Diploma', fieldOfStudy: 'Aeronautics' }))
      .toBe('Higher National Diploma in Aeronautics');
  });
});

describe('O-Level and A-Level', () => {
  test('no system on file is UNEB', () => {
    expect(systemOf({}, 'OLevel')).toBe('UNEB');
    expect(systemOf({ aLevelSystem: 'Cambridge' }, 'ALevel')).toBe('Cambridge');
  });

  test('grades follow the system', () => {
    expect(examGradeError('OLevel', 'UNEB', '3')).toBeNull();
    expect(examGradeError('OLevel', 'UNEB', 'B')).toMatch(/one of/);
    expect(examGradeError('OLevel', 'UNEBNew', 'B')).toBeNull();
    expect(examGradeError('OLevel', 'KCSE', 'B+')).toBeNull();
    expect(examGradeError('ALevel', 'Other', 'Merit')).toBeNull();
    expect(examGradeError('ALevel', 'Other', 'x'.repeat(11))).toMatch(/10 characters/);
    expect(examGradeError('OLevel', 'NotSat', '1')).toMatch(/did not sit O-Level/);
    expect(examGradeError('OLevel', 'UNEB', ' ')).toBe('Grade is required');
  });
});

test('trainings are the same when their name and provider are', () => {
  expect(trainingKey({ name: 'Fire Safety ', provider: 'EACAA' })).toBe(trainingKey({ name: 'fire safety', provider: 'eacaa' }));
  expect(trainingKey({ name: 'Fire Safety', provider: 'EACAA' })).not.toBe(trainingKey({ name: 'Fire Safety', provider: 'ICAO' }));
});
