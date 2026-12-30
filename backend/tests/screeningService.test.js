const {
  screenApplication, scoreApplication, evaluateEssentialCriteria,
  highestEducationLevel, matchesFieldOfStudy, computeExperienceYears,
  computeAge, evaluateAge, evaluateFlyingHours, evaluateExamGrades, evaluateDegreeClass, assessEligibility
} = require('../src/services/screeningService');

describe('highestEducationLevel', () => {
  test('ignores rows with an unmapped (null) qualificationLevel', () => {
    expect(highestEducationLevel([
      { qualificationLevel: null },
      { qualificationLevel: 'Bachelors' },
      { qualificationLevel: null }
    ])).toBe('Bachelors');
  });

  test('returns null when every row is unmapped', () => {
    expect(highestEducationLevel([{ qualificationLevel: null }, { qualificationLevel: null }])).toBeNull();
  });

  test('returns null with no rows at all', () => {
    expect(highestEducationLevel([])).toBeNull();
  });
});

describe('matchesFieldOfStudy', () => {
  test('null when the vacancy sets no preference', () => {
    expect(matchesFieldOfStudy([{ fieldOfStudy: 'Aeronautical Engineering' }], null)).toBeNull();
  });

  test('null when the candidate has no fieldOfStudy on file', () => {
    expect(matchesFieldOfStudy([], 'Air Traffic Management')).toBeNull();
    expect(matchesFieldOfStudy([{ fieldOfStudy: null }], 'Air Traffic Management')).toBeNull();
  });

  test('matches case-insensitively as a substring in either direction', () => {
    expect(matchesFieldOfStudy([{ fieldOfStudy: 'air traffic management studies' }], 'Air Traffic Management')).toBe(true);
    expect(matchesFieldOfStudy([{ fieldOfStudy: 'Air Traffic Management' }], 'air traffic management studies')).toBe(true);
  });

  test('false on a genuine mismatch', () => {
    expect(matchesFieldOfStudy([{ fieldOfStudy: 'Accounting' }], 'Air Traffic Management')).toBe(false);
  });
});

describe('screenApplication', () => {
  const baseVacancy = { minimumEducationLevel: null, minimumExperienceYears: null, preferredFieldOfStudy: null };
  const baseApplication = {
    referees: [
      { name: 'A Referee', phone: '0700000001', email: 'a@example.com' },
      { name: 'B Referee', phone: '0700000002', email: 'b@example.com' },
      { name: 'C Referee', phone: '0700000003', email: 'c@example.com' }
    ]
  };

  test('flags unmapped education distinctly from below-minimum', () => {
    const candidate = { education: [{ qualificationLevel: null }], workExperience: [{ startDate: '2020-01-01', endDate: null }] };
    const result = screenApplication(baseApplication, candidate, { ...baseVacancy, minimumEducationLevel: 'Bachelors' });
    expect(result.passed).toBe(false);
    expect(result.reasons).toContain('Education on file has not been classified by level yet - minimum education requirement could not be verified');
    expect(result.reasons.some((r) => r.startsWith('Below minimum education level'))).toBe(false);
  });

  test('still reports below-minimum when education is mapped but insufficient', () => {
    const candidate = { education: [{ qualificationLevel: 'Diploma' }], workExperience: [{ startDate: '2020-01-01', endDate: null }] };
    const result = screenApplication(baseApplication, candidate, { ...baseVacancy, minimumEducationLevel: 'Bachelors' });
    expect(result.reasons).toContain('Below minimum education level (requires Bachelors, has Diploma)');
  });

  test('passes a candidate who meets a mapped minimum', () => {
    const candidate = { education: [{ qualificationLevel: 'Masters' }], workExperience: [{ startDate: '2020-01-01', endDate: null }] };
    const result = screenApplication(baseApplication, candidate, { ...baseVacancy, minimumEducationLevel: 'Bachelors' });
    expect(result.passed).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  test('fieldOfStudyMatch never affects passed/reasons even on a mismatch', () => {
    const candidate = {
      education: [{ qualificationLevel: 'Bachelors', fieldOfStudy: 'Accounting' }],
      workExperience: [{ startDate: '2020-01-01', endDate: null }]
    };
    const result = screenApplication(baseApplication, candidate, {
      ...baseVacancy, minimumEducationLevel: 'Bachelors', preferredFieldOfStudy: 'Air Traffic Management'
    });
    expect(result.passed).toBe(true);
    expect(result.reasons).toEqual([]);
    expect(result.fieldOfStudyMatch).toBe(false);
  });

  const goodCandidate = {
    education: [{ qualificationLevel: 'Bachelors' }],
    workExperience: [{ startDate: '2020-01-01', endDate: null }]
  };

  test('a disqualifying answer that matches requiredAnswer never fails screening', () => {
    const application = {
      ...baseApplication,
      disqualifyingResponses: [{ id: '1', text: '26 years or younger?', requiredAnswer: 'Yes', answer: true }]
    };
    const result = screenApplication(application, goodCandidate, baseVacancy);
    expect(result.passed).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  test('a disqualifying answer that contradicts requiredAnswer fails screening, unlike a desirable "No"', () => {
    const application = {
      ...baseApplication,
      disqualifyingResponses: [{ id: '1', text: '26 years or younger?', requiredAnswer: 'Yes', answer: false }]
    };
    const result = screenApplication(application, goodCandidate, baseVacancy);
    expect(result.passed).toBe(false);
    expect(result.reasons).toContain('Disqualifying requirement not met: "26 years or younger?"');
  });

  test('requiredAnswer of "No" is honored - answering Yes there is what fails', () => {
    const application = {
      ...baseApplication,
      disqualifyingResponses: [{ id: '1', text: 'Previously terminated for cause?', requiredAnswer: 'No', answer: true }]
    };
    const result = screenApplication(application, goodCandidate, baseVacancy);
    expect(result.passed).toBe(false);

    const okApplication = {
      ...baseApplication,
      disqualifyingResponses: [{ id: '1', text: 'Previously terminated for cause?', requiredAnswer: 'No', answer: false }]
    };
    expect(screenApplication(okApplication, goodCandidate, baseVacancy).passed).toBe(true);
  });

  test('no disqualifyingResponses at all never fails screening', () => {
    const result = screenApplication(baseApplication, goodCandidate, baseVacancy);
    expect(result.passed).toBe(true);
  });

  test('a number-type disqualifying answer at or above minValue passes, below it fails', () => {
    const requirement = { id: '1', text: 'What is your CGPA?', answerType: 'number', minValue: 3 };
    const passing = screenApplication(
      { ...baseApplication, disqualifyingResponses: [{ ...requirement, answer: 3.5 }] }, goodCandidate, baseVacancy
    );
    expect(passing.passed).toBe(true);

    const failing = screenApplication(
      { ...baseApplication, disqualifyingResponses: [{ ...requirement, answer: 2.9 }] }, goodCandidate, baseVacancy
    );
    expect(failing.passed).toBe(false);
    expect(failing.reasons).toContain('Disqualifying requirement not met: "What is your CGPA?"');
  });

  test('below the minimum class of degree fails screening, a class not on file is reported distinctly', () => {
    const min = { ...baseVacancy, minimumDegreeClass: 'SecondUpper' };
    const withLowClass = { ...goodCandidate, education: [{ qualificationLevel: 'Bachelors', status: 'Completed', classOfDegree: 'SecondLower' }] };
    expect(screenApplication(baseApplication, withLowClass, min).reasons)
      .toContain('Below minimum class of degree (requires Second Class (Upper), has Second Class (Lower))');

    const withNoClass = { ...goodCandidate, education: [{ qualificationLevel: 'Bachelors' }] };
    expect(screenApplication(baseApplication, withNoClass, min).reasons)
      .toContain('Class of degree not on file - could not verify the minimum class of degree (Second Class (Upper))');
  });

  test('a US or other class is left to HR, never refused', () => {
    const min = { ...baseVacancy, minimumDegreeClass: 'SecondUpper' };
    const us = { ...goodCandidate, education: [{ qualificationLevel: 'Bachelors', status: 'Completed', classOfDegree: 'CumLaude' }] };
    expect(screenApplication(baseApplication, us, min).reasons.some((r) => /class of degree/.test(r))).toBe(false);
    expect(evaluateEssentialCriteria(us, min).find((r) => r.key === 'degreeClass')).toMatchObject({ met: null, detail: 'Cum laude - compare by hand' });
  });

  test('a qualification still being studied does not meet the minimum level', () => {
    const min = { ...baseVacancy, minimumEducationLevel: 'Masters' };
    const studying = { ...goodCandidate, education: [{ qualificationLevel: 'Bachelors', status: 'Completed' }, { qualificationLevel: 'Masters', status: 'Ongoing' }] };
    expect(screenApplication(baseApplication, studying, min).reasons).toContain('Below minimum education level (requires Masters, has Bachelors)');
    const onlyStudying = { ...goodCandidate, education: [{ qualificationLevel: 'Masters', status: 'Ongoing' }] };
    expect(screenApplication(baseApplication, onlyStudying, min).reasons)
      .toContain('Below minimum education level (requires Masters; a qualification still being studied does not count)');
    // Entries from before statuses count as they did.
    const before = { ...goodCandidate, education: [{ qualificationLevel: 'Masters' }] };
    expect(screenApplication(baseApplication, before, min).reasons.some((r) => /education level/.test(r))).toBe(false);
  });
});

describe('scoreApplication', () => {
  const baseVacancy = { minimumEducationLevel: null, minimumExperienceYears: null, preferredFieldOfStudy: null };

  test('zero score with nothing to credit', () => {
    const candidate = { education: [], workExperience: [] };
    const result = scoreApplication({ desirableResponses: [] }, candidate, baseVacancy);
    expect(result.score).toBe(0);
    expect(result.reasons).toEqual([]);
  });

  test('credits education strictly above the minimum, not merely meeting it', () => {
    const candidate = { education: [{ qualificationLevel: 'Bachelors' }], workExperience: [] };
    const exact = scoreApplication({ desirableResponses: [] }, candidate, { ...baseVacancy, minimumEducationLevel: 'Bachelors' });
    expect(exact.score).toBe(0);

    // Bachelors -> Masters is 2 ranks apart (Postgraduate sits between
    // them in EducationLevel's declared order), not 1 - the credit
    // reflects actual rank distance, not just "any level higher".
    const above = scoreApplication({ desirableResponses: [] },
      { education: [{ qualificationLevel: 'Masters' }], workExperience: [] },
      { ...baseVacancy, minimumEducationLevel: 'Bachelors' });
    expect(above.score).toBe(2);
    expect(above.reasons).toContain('+2 education exceeds minimum (Masters vs Bachelors required)');
  });

  test('caps experience credit so long tenure does not dominate', () => {
    const candidate = {
      education: [],
      workExperience: [{ startDate: '2000-01-01', endDate: null }] // ~26 years
    };
    const result = scoreApplication({ desirableResponses: [] }, candidate, { ...baseVacancy, minimumExperienceYears: 2 });
    expect(result.score).toBe(5); // EXPERIENCE_SCORE_CAP_YEARS
    expect(result.reasons[0]).toMatch(/capped at 5/);
  });

  test('adds 1 point per desirable requirement answered Yes, ignores No', () => {
    const application = {
      desirableResponses: [
        { id: '1', answer: true }, { id: '2', answer: true }, { id: '3', answer: false }
      ]
    };
    const result = scoreApplication(application, { education: [], workExperience: [] }, baseVacancy);
    expect(result.score).toBe(2);
    expect(result.reasons).toContain('+2 met 2 desirable requirement(s)');
  });

  test('credits a class of degree above the minimum, capped', () => {
    const candidate = { education: [{ qualificationLevel: 'Bachelors', classOfDegree: 'FirstClass' }], workExperience: [] };
    const result = scoreApplication({ desirableResponses: [] }, candidate, { ...baseVacancy, minimumDegreeClass: 'Pass' });
    expect(result.score).toBe(2); // DEGREE_CLASS_SCORE_CAP - three classes above
    expect(result.reasons[0]).toMatch(/class of degree above the minimum/);
  });

  test('a number-type desirable answer at or above minValue counts as met, below it does not', () => {
    const requirement = { id: '1', answerType: 'number', minValue: 5 };
    const met = scoreApplication(
      { desirableResponses: [{ ...requirement, answer: 5 }] }, { education: [], workExperience: [] }, baseVacancy
    );
    expect(met.score).toBe(1);
    expect(met.reasons).toContain('+1 met 1 desirable requirement(s)');

    const notMet = scoreApplication(
      { desirableResponses: [{ ...requirement, answer: 4 }] }, { education: [], workExperience: [] }, baseVacancy
    );
    expect(notMet.score).toBe(0);
  });

  test('adds 1 point on a field-of-study match, nothing on a miss', () => {
    const candidate = { education: [{ fieldOfStudy: 'Air Traffic Management' }], workExperience: [] };
    const match = scoreApplication({ desirableResponses: [] }, candidate, { ...baseVacancy, preferredFieldOfStudy: 'Air Traffic Management' });
    expect(match.score).toBe(1);

    const miss = scoreApplication({ desirableResponses: [] },
      { education: [{ fieldOfStudy: 'Accounting' }], workExperience: [] },
      { ...baseVacancy, preferredFieldOfStudy: 'Air Traffic Management' });
    expect(miss.score).toBe(0);
  });
});

describe('evaluateEssentialCriteria', () => {
  const baseVacancy = { minimumEducationLevel: null, minimumExperienceYears: null, preferredFieldOfStudy: null };

  test('returns no rows when the vacancy sets no minimums', () => {
    expect(evaluateEssentialCriteria({ education: [], workExperience: [] }, baseVacancy)).toEqual([]);
  });

  test('itemizes each minimum the vacancy sets, independently of the other', () => {
    const candidate = { education: [{ qualificationLevel: 'Masters' }], workExperience: [{ startDate: '2015-01-01', endDate: null }] };
    const results = evaluateEssentialCriteria(candidate, { ...baseVacancy, minimumEducationLevel: 'Bachelors', minimumExperienceYears: 3 });
    expect(results).toHaveLength(2);
    expect(results.map((r) => r.key)).toEqual(['education', 'experience']);
    expect(results.every((r) => r.met)).toBe(true);
  });

  test('education row reflects missing/unmapped/below/meets/exceeds distinctly', () => {
    const min = { ...baseVacancy, minimumEducationLevel: 'Bachelors' };

    expect(evaluateEssentialCriteria({ education: [], workExperience: [] }, min)[0]).toMatchObject({ met: false, detail: 'No education record on file' });
    expect(evaluateEssentialCriteria({ education: [{ qualificationLevel: null }], workExperience: [] }, min)[0])
      .toMatchObject({ met: false, detail: 'Education on file has not been classified by level yet' });
    expect(evaluateEssentialCriteria({ education: [{ qualificationLevel: 'Diploma' }], workExperience: [] }, min)[0])
      .toMatchObject({ met: false, detail: 'Below minimum (has Diploma)' });
    expect(evaluateEssentialCriteria({ education: [{ qualificationLevel: 'Bachelors' }], workExperience: [] }, min)[0])
      .toMatchObject({ met: true, detail: 'Meets minimum exactly (Bachelors)' });
    expect(evaluateEssentialCriteria({ education: [{ qualificationLevel: 'Masters' }], workExperience: [] }, min)[0])
      .toMatchObject({ met: true, detail: 'Exceeds minimum (has Masters) - +2 to shortlist score' });
  });

  test('experience row detail matches scoreApplication credit, including the cap', () => {
    const min = { ...baseVacancy, minimumExperienceYears: 2 };
    const result = evaluateEssentialCriteria({ education: [], workExperience: [{ startDate: '2000-01-01', endDate: null }] }, min)[0];
    expect(result.met).toBe(true);
    expect(result.detail).toMatch(/capped/);
  });

  test('degreeClass row reflects missing/below/meets/exceeds distinctly', () => {
    const min = { ...baseVacancy, minimumDegreeClass: 'SecondLower' };
    const degree = (classOfDegree) => ({ education: [{ qualificationLevel: 'Bachelors', status: 'Completed', classOfDegree }], workExperience: [] });
    expect(evaluateEssentialCriteria({ education: [], workExperience: [] }, min)[0]).toMatchObject({ key: 'degreeClass', met: false, detail: "No class of a completed bachelor's degree on file" });
    expect(evaluateEssentialCriteria(degree('Pass'), min)[0]).toMatchObject({ met: false, detail: 'Below minimum (has Pass)' });
    expect(evaluateEssentialCriteria(degree('SecondLower'), min)[0]).toMatchObject({ met: true, detail: 'Meets minimum exactly (Second Class (Lower))' });
    expect(evaluateEssentialCriteria(degree('FirstClass'), min)[0]).toMatchObject({ met: true, detail: 'Exceeds minimum (First Class) - +2 to shortlist score' });
  });
});

describe('computeAge', () => {
  test('counts a full year only once the birthday has passed', () => {
    expect(computeAge('2000-06-15', new Date('2026-06-14'))).toBe(25);
    expect(computeAge('2000-06-15', new Date('2026-06-15'))).toBe(26);
    expect(computeAge('2000-06-15', new Date('2026-06-16'))).toBe(26);
  });
});

describe('evaluateAge', () => {
  const baseVacancy = { deadline: '2026-09-19T00:00:00.000Z' };

  test('null when the vacancy sets neither bound', () => {
    expect(evaluateAge({ dateOfBirth: '2000-01-01' }, baseVacancy)).toBeNull();
  });

  test('missing when the vacancy sets a bound but the candidate has no date of birth', () => {
    expect(evaluateAge({ dateOfBirth: null }, { ...baseVacancy, maximumAge: 26 }))
      .toMatchObject({ status: 'missing', age: null });
  });

  test('evaluates against the vacancy deadline, not today - matches real UCAA advert wording', () => {
    // Turns 27 on 2026-09-20, the day after this vacancy's deadline - so
    // as of the deadline itself, still 26.
    const candidate = { dateOfBirth: '1999-09-20' };
    expect(evaluateAge(candidate, { ...baseVacancy, maximumAge: 26 })).toMatchObject({ status: 'meets', age: 26 });
  });

  test('below the minimum and above the maximum are reported distinctly', () => {
    expect(evaluateAge({ dateOfBirth: '2010-01-01' }, { ...baseVacancy, minimumAge: 21 })).toMatchObject({ status: 'below' });
    expect(evaluateAge({ dateOfBirth: '1970-01-01' }, { ...baseVacancy, maximumAge: 26 })).toMatchObject({ status: 'above' });
  });
});

describe('evaluateFlyingHours', () => {
  const baseVacancy = { minimumFlyingHours: null };

  test('null when the vacancy sets no minimum', () => {
    expect(evaluateFlyingHours({ flyingHours: 500 }, baseVacancy)).toBeNull();
  });

  test('missing when the vacancy sets a minimum but the candidate has none on file', () => {
    expect(evaluateFlyingHours({ flyingHours: null }, { minimumFlyingHours: 200 }))
      .toMatchObject({ status: 'missing', hours: null });
  });

  test('below/meets/exceeds compare correctly', () => {
    expect(evaluateFlyingHours({ flyingHours: 150 }, { minimumFlyingHours: 200 })).toMatchObject({ status: 'below' });
    expect(evaluateFlyingHours({ flyingHours: 200 }, { minimumFlyingHours: 200 })).toMatchObject({ status: 'meets' });
    expect(evaluateFlyingHours({ flyingHours: 250 }, { minimumFlyingHours: 200 })).toMatchObject({ status: 'exceeds', diff: 50 });
  });
});

describe('evaluateDegreeClass', () => {
  const bachelors = (classOfDegree, extra = {}) => ({ qualificationLevel: 'Bachelors', status: 'Completed', classOfDegree, ...extra });
  test('null when the vacancy sets no minimum', () => {
    expect(evaluateDegreeClass([bachelors('FirstClass')], null)).toBeNull();
  });

  test('missing when no completed bachelor\'s degree has a class on file', () => {
    expect(evaluateDegreeClass([], 'SecondLower')).toMatchObject({ status: 'missing' });
    expect(evaluateDegreeClass([bachelors(null)], 'SecondLower')).toMatchObject({ status: 'missing' });
    expect(evaluateDegreeClass([bachelors('FirstClass', { status: 'Ongoing' })], 'SecondLower')).toMatchObject({ status: 'missing' });
    expect(evaluateDegreeClass([{ qualificationLevel: 'Masters', status: 'Completed', classOfDegree: 'Distinction' }], 'SecondLower')).toMatchObject({ status: 'missing' });
  });

  test('below/meets/exceeds compare correctly, Third Class counting as a Pass', () => {
    expect(evaluateDegreeClass([bachelors('Pass')], 'SecondLower')).toMatchObject({ status: 'below', diff: -1 });
    expect(evaluateDegreeClass([bachelors('ThirdClass')], 'Pass')).toMatchObject({ status: 'meets' });
    expect(evaluateDegreeClass([bachelors('SecondUpper')], 'SecondLower')).toMatchObject({ status: 'exceeds', diff: 1 });
  });

  test('takes the best class across degrees, and leaves a class it cannot compare to HR', () => {
    expect(evaluateDegreeClass([bachelors('Pass'), bachelors('FirstClass')], 'SecondUpper')).toMatchObject({ status: 'exceeds', degreeClass: 'First Class' });
    expect(evaluateDegreeClass([bachelors('Pass'), bachelors('MagnaCumLaude')], 'SecondUpper')).toMatchObject({ status: 'check', degreeClass: 'Magna cum laude' });
    expect(evaluateDegreeClass([bachelors('Other', { classOther: 'Honours' })], 'SecondUpper')).toMatchObject({ status: 'check', degreeClass: 'Honours' });
  });
});

describe('evaluateExamGrades with how the examination was sat', () => {
  const baseVacancy = { minimumEducationLevel: null, minimumExperienceYears: null, preferredFieldOfStudy: null };
  const referee = (n) => ({ name: 'Referee ' + n, phone: '070000000' + n, email: 'r' + n + '@example.com' });
  const baseApplication = { referees: [referee(1), referee(2), referee(3)] };
  const goodCandidate = { education: [{ qualificationLevel: 'Bachelors' }], workExperience: [{ startDate: '2020-01-01', endDate: null }] };
  const required = [{ id: '1', level: 'OLevel', subject: 'Mathematics', minGrade: '6' }];
  test('UNEB (or nothing said, as before) is compared', () => {
    expect(evaluateExamGrades([{ level: 'OLevel', subject: 'Mathematics', grade: '3' }], required, { oLevelSystem: null })[0]).toMatchObject({ status: 'meets' });
  });
  test('another system is left to HR; did not sit has no grade', () => {
    expect(evaluateExamGrades([{ level: 'OLevel', subject: 'Mathematics', grade: 'B' }], required, { oLevelSystem: 'KCSE' })[0])
      .toMatchObject({ status: 'check', candidateGrade: 'B', system: 'Kenya KCSE' });
    expect(evaluateExamGrades([], required, { oLevelSystem: 'NotSat' })[0]).toMatchObject({ status: 'notSat' });
    const vacancy = { ...baseVacancy, requiredExamGrades: required };
    expect(screenApplication(baseApplication, { ...goodCandidate, oLevelSystem: 'NotSat', examGrades: [] }, vacancy).reasons)
      .toContain('Did not sit O-Level - Mathematics grade required');
    const kcse = { ...goodCandidate, oLevelSystem: 'KCSE', examGrades: [{ level: 'OLevel', subject: 'Mathematics', grade: 'B' }] };
    expect(screenApplication(baseApplication, kcse, vacancy).reasons.some((r) => /O-Level/.test(r))).toBe(false);
    expect(evaluateEssentialCriteria(kcse, vacancy).find((r) => r.key === 'examGrade-1')).toMatchObject({ met: null });
  });
});

describe('evaluateExamGrades', () => {
  test('empty array when the vacancy requires none', () => {
    expect(evaluateExamGrades([], null)).toEqual([]);
  });

  test('missing when the candidate has no grade on file for that subject/level', () => {
    const result = evaluateExamGrades([], [{ id: '1', level: 'OLevel', subject: 'Mathematics', minGrade: '6' }]);
    expect(result[0]).toMatchObject({ status: 'missing', candidateGrade: null });
  });

  test('meets when a passing grade is on file, below when not', () => {
    const grades = [{ level: 'OLevel', subject: 'Mathematics', grade: '3' }];
    expect(evaluateExamGrades(grades, [{ id: '1', level: 'OLevel', subject: 'Mathematics', minGrade: '6' }])[0])
      .toMatchObject({ status: 'meets', candidateGrade: '3' });
    expect(evaluateExamGrades(grades, [{ id: '1', level: 'OLevel', subject: 'Mathematics', minGrade: '2' }])[0])
      .toMatchObject({ status: 'below', candidateGrade: '3' });
  });

  test('subject matching is case-insensitive and level-scoped', () => {
    const grades = [{ level: 'ALevel', subject: 'physics', grade: 'B' }];
    expect(evaluateExamGrades(grades, [{ id: '1', level: 'ALevel', subject: 'Physics', minGrade: 'C' }])[0])
      .toMatchObject({ status: 'meets' });
    // Same subject name but wrong level - an O-Level requirement must not
    // match an A-Level row.
    expect(evaluateExamGrades(grades, [{ id: '1', level: 'OLevel', subject: 'Physics', minGrade: '6' }])[0])
      .toMatchObject({ status: 'missing' });
  });

  test('a retake picks the best grade on file, not just the first row', () => {
    const grades = [
      { level: 'OLevel', subject: 'English', grade: '8' },
      { level: 'OLevel', subject: 'English', grade: '3' }
    ];
    expect(evaluateExamGrades(grades, [{ id: '1', level: 'OLevel', subject: 'English', minGrade: '6' }])[0])
      .toMatchObject({ status: 'meets', candidateGrade: '3' });
  });

  test('when no retake passes, reports the best grade actually achieved, not the first', () => {
    const grades = [
      { level: 'ALevel', subject: 'Chemistry', grade: 'F' },
      { level: 'ALevel', subject: 'Chemistry', grade: 'D' }
    ];
    expect(evaluateExamGrades(grades, [{ id: '1', level: 'ALevel', subject: 'Chemistry', minGrade: 'C' }])[0])
      .toMatchObject({ status: 'below', candidateGrade: 'D' });
  });
});

describe('computeExperienceYears', () => {
  test('does not double-count overlapping concurrent jobs', () => {
    const years = computeExperienceYears([
      { startDate: '2020-01-01', endDate: '2022-01-01' },
      { startDate: '2021-01-01', endDate: '2021-06-01' }
    ]);
    expect(years).toBeCloseTo(2, 1);
  });
});

describe('assessEligibility', () => {
  const candidate = {
    education: [{ qualificationLevel: 'Bachelors' }],
    workExperience: [{ startDate: '2015-01-01', endDate: '2020-01-01' }]
  };
  const question = { id: 'q1', text: 'Have you ever been convicted of a criminal offence?', requiredAnswer: 'No' };

  test('eligible when the profile meets every minimum and no Disqualifying question is failed', () => {
    const result = assessEligibility(
      { disqualifyingResponses: [{ ...question, answer: false }] },
      candidate,
      { minimumEducationLevel: 'Diploma', minimumExperienceYears: 3, disqualifyingRequirements: [question] }
    );
    expect(result).toEqual({ eligible: true, reasons: [], unanswered: [] });
  });

  test('a wrong answer to a Disqualifying question makes the candidate ineligible', () => {
    const result = assessEligibility({ disqualifyingResponses: [{ ...question, answer: true }] }, candidate, { disqualifyingRequirements: [question] });
    expect(result.eligible).toBe(false);
    expect(result.reasons).toEqual([`Disqualifying requirement not met: "${question.text}"`]);
  });

  test('missing profile data for a minimum counts against eligibility', () => {
    const result = assessEligibility(null, candidate, { minimumAge: 21 });
    expect(result.eligible).toBe(false);
    expect(result.reasons[0]).toMatch(/Date of birth not on file/);
  });

  test('Qualifying (desirable) answers never block', () => {
    const result = assessEligibility(
      { desirableResponses: [{ id: 'd1', text: 'Do you hold a Masters?', answer: false }] },
      candidate, { desirableRequirements: [{ id: 'd1', text: 'Do you hold a Masters?' }] }
    );
    expect(result.eligible).toBe(true);
  });

  test('lists Disqualifying questions not answered yet, without calling them failures', () => {
    const result = assessEligibility(null, candidate, { disqualifyingRequirements: [question] });
    expect(result).toEqual({ eligible: true, reasons: [], unanswered: [question.text] });
  });
});
