const {
  defaultCriteria, normalizeCriteria, planAssignments, computeResultsV1: computeResults, computeResults: computeCurrent,
  sheetPoints, validRating, shortlistFromResults, joinAlternatives, MET, PARTLY, NOT_MET
} = require('../src/services/shortlistCommitteeService');

const E1 = { id: 'e1e1e1', kind: 'Essential', label: 'Degree', weight: 1 };
const E2 = { id: 'e2e2e2', kind: 'Essential', label: 'Experience', weight: 1 };
const D1 = { id: 'd1d1d1', kind: 'Desirable', label: 'Masters', weight: 1 };
const CRITERIA = [E1, E2, D1];

// One applicant: each rater is [e1, e2, d1].
function applicant(applicationId, raters, extra = {}) {
  return {
    applicationId,
    experienceYears: extra.experienceYears || 0,
    ratings: raters.map(([e1, e2, d1], i) => ({
      memberSubmitted: extra.unsubmitted?.includes(i) ? false : true,
      conflict: extra.conflicts?.includes(i) || false,
      values: { e1e1e1: e1, e2e2e2: e2, d1d1d1: d1 }
    }))
  };
}

// Scoring 1 - exercises closed before 3 Dec 2026.
describe('computeResults (scoring 1)', () => {
  test('bands follow the committee\'s agreement on essential criteria', () => {
    const rows = computeResults(CRITERIA, [
      applicant(1, [[MET, MET, 4], [MET, MET, 4], [MET, MET, 2]]), // unanimous
      applicant(2, [[MET, MET, 5], [MET, NOT_MET, 5], [MET, MET, 5]]), // majority
      applicant(3, [[MET, MET, 5], [MET, PARTLY, 5], [MET, NOT_MET, 5]]), // E2 has no majority
      applicant(4, [[MET, MET, 5], [NOT_MET, MET, 5], [NOT_MET, MET, 5]]) // majority: E1 not met
    ]);
    const band = Object.fromEntries(rows.map((r) => [r.applicationId, r.band]));
    expect(band).toEqual({ 1: 'Unanimous', 2: 'Majority', 3: 'Disputed', 4: 'NotQualified' });
    // Settled essentials outrank a better desirable score.
    expect(rows.map((r) => r.applicationId)).toEqual([1, 2, 3, 4]);
    expect(rows.find((r) => r.applicationId === 3).disputed).toEqual(['e2e2e2']);
  });

  test('within a band, the weighted consensus score decides, then agreement', () => {
    const rows = computeResults(CRITERIA, [
      applicant(1, [[MET, MET, 3], [MET, MET, 3], [MET, MET, 3]]),
      applicant(2, [[MET, MET, 5], [MET, MET, 4], [MET, MET, 3]]),
      // Same average desirable (4) as #2, but a split committee.
      applicant(3, [[MET, MET, 5], [MET, MET, 5], [MET, MET, 2]])
    ]);
    expect(rows.map((r) => [r.applicationId, r.rank])).toEqual([[2, 1], [3, 2], [1, 3]]);
    expect(rows[0].agreement).toBeGreaterThan(rows[1].agreement);
  });

  test('applicants equal on every measure share a rank', () => {
    const same = [[MET, MET, 4], [MET, MET, 4], [MET, MET, 4]];
    const rows = computeResults(CRITERIA, [applicant(1, same), applicant(2, same), applicant(3, [[MET, MET, 1], [MET, MET, 1], [MET, MET, 1]])]);
    expect(rows.map((r) => r.rank)).toEqual([1, 1, 3]);
  });

  test('a chair ruling settles a disputed criterion', () => {
    const rows = computeResults(CRITERIA, [applicant(1, [[MET, MET, 3], [MET, PARTLY, 3], [MET, NOT_MET, 3]])],
      [{ applicationId: 1, criterionId: 'e2e2e2', outcome: 'Met' }]);
    expect(rows[0].band).toBe('Majority');
    expect(rows[0].criteria.find((c) => c.id === 'e2e2e2').decidedByChair).toBe(true);
  });

  test('only submitted, non-conflicted ratings count', () => {
    const rows = computeResults(CRITERIA, [
      applicant(1, [[MET, MET, 3], [MET, MET, 3], [NOT_MET, NOT_MET, 1], [NOT_MET, NOT_MET, 1]], { unsubmitted: [2], conflicts: [3] })
    ]);
    expect(rows[0].raterCount).toBe(2);
    expect(rows[0].band).toBe('Unanimous');
  });

  test('with fewer than two counted raters, every essential goes to the chair', () => {
    const rows = computeResults(CRITERIA, [applicant(1, [[MET, MET, 3], [NOT_MET, NOT_MET, 1]], { conflicts: [1] })]);
    expect(rows[0].band).toBe('Disputed');
    expect(rows[0].disputed).toEqual(['e1e1e1', 'e2e2e2']);
    expect(rows[0].criteria[0].tooFewRaters).toBe(true);
  });

  test('an applicant nobody has rated is disputed, never qualified by default', () => {
    const rows = computeResults(CRITERIA, [applicant(1, [])]);
    expect(rows[0].band).toBe('Disputed');
  });
});

describe('shortlistFromResults', () => {
  const rows = [
    { applicationId: 1, band: 'Unanimous', rank: 1 },
    { applicationId: 2, band: 'Majority', rank: 2 },
    { applicationId: 3, band: 'Majority', rank: 2 },
    { applicationId: 4, band: 'Majority', rank: 4 },
    { applicationId: 5, band: 'NotQualified', rank: 5 }
  ];

  test('takes the top N and everyone tied at the cut line', () => {
    expect(shortlistFromResults(rows, 2, 1)).toEqual([1, 2, 3]);
    expect(shortlistFromResults(rows, 4, 1)).toEqual([1, 2, 3, 4]);
  });

  test('never includes an applicant the committee found not qualified', () => {
    expect(() => shortlistFromResults(rows, 5, 1)).toThrow(/Only 4/);
  });

  test('must cover at least the number of posts', () => {
    expect(() => shortlistFromResults(rows, 2, 3)).toThrow(/at least 3/);
  });
});

describe('planAssignments', () => {
  test('small committees: everyone rates everyone', () => {
    const plan = planAssignments([1, 2], [10, 11, 12], { ratersPerApplicant: 3 });
    expect(plan).toHaveLength(6);
    expect(plan.every((p) => !p.calibration)).toBe(true);
  });

  test('large pools: a shared calibration set, then balanced sub-panels', () => {
    const apps = Array.from({ length: 200 }, (_, i) => i + 1);
    const members = [10, 11, 12, 13, 14, 15];
    const plan = planAssignments(apps, members, { ratersPerApplicant: 3, calibrationCount: 10 });

    const calibration = [...new Set(plan.filter((p) => p.calibration).map((p) => p.applicationId))];
    expect(calibration).toHaveLength(10);
    for (const id of calibration) expect(plan.filter((p) => p.applicationId === id)).toHaveLength(6);
    for (const id of apps.filter((a) => !calibration.includes(a))) {
      const raters = plan.filter((p) => p.applicationId === id).map((p) => p.memberId);
      expect(new Set(raters).size).toBe(3);
    }
    const loads = members.map((m) => plan.filter((p) => p.memberId === m).length);
    expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(1);
    expect(loads[0]).toBe(10 + 95); // 10 calibration + 190*3/6
  });

  test('the calibration set is drawn at random, not the earliest applicants', () => {
    const apps = Array.from({ length: 100 }, (_, i) => i + 1);
    const members = [10, 11, 12, 13, 14];
    const setOf = (random) => [...new Set(planAssignments(apps, members, { ratersPerApplicant: 3, calibrationCount: 5, random })
      .filter((p) => p.calibration).map((p) => p.applicationId))].sort((a, b) => a - b);

    // random() just under 1 swaps each slot with the last place: the last
    // applicant first, then the ones it displaced.
    expect(setOf(() => 0.999)).toEqual([1, 2, 3, 4, 100]);
    expect(setOf(() => 0)).toEqual([1, 2, 3, 4, 5]);
    expect(setOf(Math.random)).toHaveLength(5);
  });

  test('a calibration set larger than the pool takes everyone', () => {
    const plan = planAssignments([1, 2], [10, 11, 12, 13, 14], { ratersPerApplicant: 3, calibrationCount: 10 });
    expect(plan).toHaveLength(10);
    expect(plan.every((p) => p.calibration)).toBe(true);
  });
});

describe('criteria', () => {
  test('the default sheet comes from the vacancy\'s person specification', () => {
    const list = defaultCriteria({
      minimumEducationLevel: 'Bachelors', minimumExperienceYears: 3,
      requiredExamGrades: [{ id: 'g1', level: 'OLevel', subject: 'English', minGrade: 'C6' }],
      essentialRequirements: ['Knowledge of ICAO Annex 17'],
      desirableRequirements: [{ id: 'q1', text: 'Holds a Masters' }],
      specialSkills: ['Strong written English']
    });
    expect(list.map((c) => [c.kind, c.autoKey || c.question || null])).toEqual([
      ['Essential', 'education'], ['Essential', 'experience'], ['Essential', 'examGrade-g1'], ['Essential', null],
      ['Desirable', 'q1'], ['Desirable', null]
    ]);
  });

  test('the advert\'s wording of a requirement the system checks replaces it, not a second criterion', () => {
    const list = defaultCriteria({
      minimumEducationLevel: 'Bachelors', minimumExperienceYears: 3, preferredFieldOfStudy: 'Human Resource Management',
      essentialRequirements: [
        'A Bachelor\'s degree in Human Resource Management or a related field',
        'At least 3 years of experience in an HR role',
        'Working knowledge of the Employment Act'
      ],
      desirableQualifications: ['A postgraduate qualification in Human Resource Management', 'Membership of HRMAU'],
      specialSkills: ['Experience with an HRIS', 'Membership of HRMAU']
    });
    expect(list.map((c) => [c.kind, c.label, c.autoKey || null])).toEqual([
      ['Essential', 'A Bachelor\'s degree in Human Resource Management or a related field', 'education'],
      ['Essential', 'At least 3 years of experience in an HR role', 'experience'],
      ['Essential', 'Working knowledge of the Employment Act', null],
      ['Desirable', 'A postgraduate qualification in Human Resource Management', null],
      ['Desirable', 'Membership of HRMAU', null],
      ['Desirable', 'Experience with an HRIS', null]
    ]);
    expect(list.every((c) => !('fromAdvert' in c))).toBe(true);
  });

  test('no age criterion - submission already checks it - nor the advert\'s age line', () => {
    const list = defaultCriteria({
      minimumExperienceYears: 3, maximumAge: 40,
      essentialRequirements: ['Age: 40 years or below', 'Aged between 25 and 40 years', 'Knowledge of the Pensions Act and its age rules']
    });
    expect(list.map((c) => c.label)).toEqual(['At least 3 year(s) of relevant experience', 'Knowledge of the Pensions Act and its age rules']);
  });

  test('a requirement asking for something else than the system check stays a criterion of its own', () => {
    const list = defaultCriteria({
      minimumEducationLevel: 'Bachelors', minimumExperienceYears: 3,
      essentialRequirements: ['A Master\'s degree in Economics', '5 years of experience in management']
    });
    expect(list.map((c) => c.autoKey || null)).toEqual(['education', 'experience', null, null]);
  });

  test('HR edits are validated and keep existing ids', () => {
    const out = normalizeCriteria([{ id: 'abcdef12', kind: 'Essential', label: 'Degree in aviation', weight: 2, autoKey: 'education' }, { kind: 'Desirable', label: 'Masters' }]);
    expect(out[0]).toEqual({ id: 'abcdef12', kind: 'Essential', label: 'Degree in aviation', weight: 2, autoKey: 'education' });
    expect(out[1].id).toMatch(/^[a-f0-9]{12}$/);
    expect(() => normalizeCriteria([{ kind: 'Desirable', label: 'Masters' }])).toThrow(/Essential/);
    expect(() => normalizeCriteria([{ kind: 'Essential', label: 'Degree', weight: 9 }])).toThrow(/weight/);
  });

  // UAT, 14 Dec 2026: weight 5 is the heaviest and the default; criteria up to 600 characters.
  test('a criterion starts at weight 5 and may be up to 600 characters', () => {
    expect(defaultCriteria({ essentialRequirements: ['Knowledge of ICAO Annex 17'] })[0].weight).toBe(5);
    expect(normalizeCriteria([{ kind: 'Essential', label: 'Degree' }])[0].weight).toBe(5);
    expect(normalizeCriteria([{ kind: 'Essential', label: 'x'.repeat(600) }])[0].label).toHaveLength(600);
    expect(() => normalizeCriteria([{ kind: 'Essential', label: 'x'.repeat(601) }])).toThrow(/3 to 600 characters/);
  });

  test('alternatives the advert joins with OR make one criterion', () => {
    const list = defaultCriteria({
      essentialRequirements: [
        'A Bachelor\'s degree in Secretarial or Business Studies with at least 8 years relevant experience OR',
        'A Diploma with at least 15 years relevant experience in a reputable organization.',
        'Must have a certificate in Customer Care and Public Relations.',
        'A Degree in Law',
        'or a Degree in Public Administration'
      ]
    });
    expect(list.map((c) => c.label)).toEqual([
      'A Bachelor\'s degree in Secretarial or Business Studies with at least 8 years relevant experience OR A Diploma with at least 15 years relevant experience in a reputable organization.',
      'Must have a certificate in Customer Care and Public Relations.',
      'A Degree in Law or a Degree in Public Administration'
    ]);
  });

  test('an "or" inside a line is not a line ending in OR', () => {
    expect(joinAlternatives(['Secretarial or Business Studies', 'Typing speed 80 w.p.m.'])).toEqual(['Secretarial or Business Studies', 'Typing speed 80 w.p.m.']);
    expect(joinAlternatives(['A Diploma OR;', '', 'A Certificate'])).toEqual(['A Diploma OR; A Certificate']);
  });
});

// Scoring 2 (3 Dec 2026): essential 70 / desirable 30 by weight, pass mark
// 70, Met / Not met only, desirable 0-5 at rating / 5.
describe('scoring 2', () => {
  // The worked example agreed with HR: Senior Accountant.
  const DEG = { id: 'deg000', kind: 'Essential', label: 'Degree in Accounting', weight: 2 };
  const EXP = { id: 'exp000', kind: 'Essential', label: '5 years experience', weight: 1 };
  const CPA = { id: 'cpa000', kind: 'Essential', label: 'CPA', weight: 1 };
  const MAS = { id: 'mas000', kind: 'Desirable', label: 'Masters', weight: 2 };
  const PUB = { id: 'pub000', kind: 'Desirable', label: 'Public sector experience', weight: 1 };
  const SHEET = [DEG, EXP, CPA, MAS, PUB];
  // Three raters agreeing on everything: essentials [deg, exp, cpa] (true = Met), desirable ratings [mas, pub].
  const agreed = (applicationId, [deg, exp, cpa], [mas, pub], extra = {}) => ({
    applicationId,
    experienceYears: extra.experienceYears || 0,
    ratings: [0, 1, 2].map(() => ({
      memberSubmitted: true, conflict: false,
      values: { deg000: deg ? MET : NOT_MET, exp000: exp ? MET : NOT_MET, cpa000: cpa ? MET : NOT_MET, mas000: mas, pub000: pub }
    }))
  });

  test('each criterion is worth its weight\'s share of 70 or 30; one worth more than 30 must be met', () => {
    const { points, mustMeet, canMiss } = sheetPoints(SHEET);
    expect(points).toEqual({ deg000: 35, exp000: 17.5, cpa000: 17.5, mas000: 20, pub000: 10 });
    expect(mustMeet).toEqual(['deg000']);
    expect(canMiss).toEqual(['exp000', 'cpa000']);
  });

  test('the worked example: a missed essential is made up by desirable points only when they reach its points', () => {
    const rows = computeCurrent(SHEET, [
      agreed(1, [true, true, true], [4, 3]), // Susan
      agreed(2, [true, true, true], [1, 1]), // Stephen
      agreed(3, [true, true, false], [5, 5]), // David
      agreed(4, [true, false, true], [2, 3]), // Peninah
      agreed(5, [false, true, true], [5, 5]) // Mark
    ]);
    const byId = Object.fromEntries(rows.map((r) => [r.applicationId, r]));
    expect([byId[1].score, byId[2].score, byId[3].score, byId[4].score, byId[5].score]).toEqual([92, 76, 82.5, 66.5, 65]);
    expect(byId[3]).toMatchObject({ essentialPoints: 52.5, desirablePoints: 30, band: 'Passed', consensus: 'Unanimous' });
    expect(byId[4].band).toBe('Failed');
    expect(byId[5].band).toBe('Failed');
    expect(rows.map((r) => r.applicationId)).toEqual([1, 3, 2, 4, 5]);
  });

  test('scores add up the exact points: three equal essentials met make 70, not 3 x 23.3 = 69.9', () => {
    const three = [
      { id: 'aaa000', kind: 'Essential', label: 'Degree', weight: 1 },
      { id: 'bbb000', kind: 'Essential', label: 'Experience', weight: 1 },
      { id: 'ccc000', kind: 'Essential', label: 'Membership', weight: 1 },
      { id: 'ddd000', kind: 'Desirable', label: 'Masters', weight: 1 }
    ];
    expect(sheetPoints(three).points).toMatchObject({ aaa000: 23.3, bbb000: 23.3, ccc000: 23.3 });
    const ratings = [0, 1].map(() => ({ memberSubmitted: true, conflict: false, values: { aaa000: MET, bbb000: MET, ccc000: MET, ddd000: 0 } }));
    const [row] = computeCurrent(three, [{ applicationId: 1, experienceYears: 3, ratings }]);
    expect(row).toMatchObject({ essentialPoints: 70, score: 70, band: 'Passed' });
  });

  test('0 means not held - no desirable points at all', () => {
    const [row] = computeCurrent(SHEET, [agreed(1, [true, true, true], [0, 0])]);
    expect(row).toMatchObject({ desirablePoints: 0, score: 70, band: 'Passed' });
  });

  test('any disagreement on an essential criterion is disputed and earns nothing until settled', () => {
    const split = agreed(1, [true, true, true], [5, 5]);
    split.ratings[2].values.cpa000 = NOT_MET;
    let [row] = computeCurrent(SHEET, [split]);
    expect(row).toMatchObject({ band: 'Disputed', disputed: ['cpa000'], essentialPoints: 52.5, consensus: null });

    [row] = computeCurrent(SHEET, [split], [{ applicationId: 1, criterionId: 'cpa000', outcome: 'Met' }]);
    expect(row).toMatchObject({ band: 'Passed', score: 100, consensus: 'Ruled' });
  });

  test('a leftover "Partly met" is no vote, and fewer than two votes goes to the chair', () => {
    const left = agreed(1, [true, true, true], [3, 3]);
    left.ratings[0].values.cpa000 = PARTLY;
    left.ratings[1].values.cpa000 = PARTLY;
    const [row] = computeCurrent(SHEET, [left]);
    expect(row.disputed).toEqual(['cpa000']);
    expect(row.criteria.find((c) => c.id === 'cpa000')).toMatchObject({ raters: 1, tooFewRaters: true });
  });

  test('ratings of members who stood down or never submitted do not count', () => {
    const a = agreed(1, [true, true, true], [5, 5]);
    a.ratings[2] = { memberSubmitted: true, conflict: true, values: { deg000: NOT_MET, exp000: NOT_MET, cpa000: NOT_MET, mas000: 0, pub000: 0 } };
    const [row] = computeCurrent(SHEET, [a]);
    expect(row).toMatchObject({ band: 'Passed', score: 100, raterCount: 2 });
  });

  test('the scales: Met / Not met, and 0 to 5', () => {
    expect(validRating(DEG, MET)).toBe(true);
    expect(validRating(DEG, PARTLY)).toBe(false);
    expect(validRating(MAS, 0)).toBe(true);
    expect(validRating(MAS, 6)).toBe(false);
    // Scoring 1 kept its own.
    expect(validRating(DEG, PARTLY, 1)).toBe(true);
    expect(validRating(MAS, 0, 1)).toBe(false);
  });

  test('a passed applicant can be proposed for interview', () => {
    const rows = computeCurrent(SHEET, [agreed(1, [true, true, true], [4, 3]), agreed(2, [false, true, true], [5, 5])]);
    expect(shortlistFromResults(rows, 1)).toEqual([1]);
  });
});
