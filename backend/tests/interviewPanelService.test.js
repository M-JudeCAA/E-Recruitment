const rules = require('../src/services/interviewPanelService');

// Interview scoring in the system (UAT, 8 Dec 2026): marks out of 100 per
// panelist, the oral score the average, a review when totals are more than
// 15 apart, the final score weighed with the competency assessment, 70 passes.

const SHEET = [
  { id: 'a', label: 'Technical knowledge', maxMarks: 60 },
  { id: 'b', label: 'Communication', maxMarks: 40 }
];
const scored = (name, a, b, extra = {}) => ({ panelistId: name, name, submitted: true, conflict: false, marks: { a, b }, ...extra });

describe('the score sheet', () => {
  test('the default sheet adds up to 100', () => {
    expect(rules.normalizeCriteria(rules.defaultCriteria()).reduce((s, c) => s + c.maxMarks, 0)).toBe(100);
  });

  test('marks must add up to 100, each a whole number', () => {
    expect(() => rules.normalizeCriteria([{ label: 'Knowledge', maxMarks: 60 }, { label: 'Communication', maxMarks: 30 }])).toThrow(/add up to 100 - they add up to 90/);
    expect(() => rules.normalizeCriteria([{ label: 'Knowledge', maxMarks: 99.5 }, { label: 'Other', maxMarks: 0.5 }])).toThrow(/whole number/);
    expect(() => rules.normalizeCriteria([{ label: '', maxMarks: 100 }])).toThrow(/needs a name/);
    const sheet = rules.normalizeCriteria([{ id: 'x', label: ' Knowledge ', maxMarks: 100 }]);
    expect(sheet).toEqual([{ id: 'x', label: 'Knowledge', maxMarks: 100 }]);
  });

  test('a mark is 0 to the maximum, in half marks', () => {
    expect(rules.validMark(SHEET[1], 40)).toBe(true);
    expect(rules.validMark(SHEET[1], 12.5)).toBe(true);
    expect(rules.validMark(SHEET[1], 12.3)).toBe(false);
    expect(rules.validMark(SHEET[1], 41)).toBe(false);
    expect(rules.validMark(SHEET[1], -1)).toBe(false);
    expect(rules.validMark(SHEET[1], '')).toBe(false);
    expect(rules.complete(SHEET, { a: 50 })).toBe(false);
    expect(rules.complete(SHEET, { a: 50, b: 0 })).toBe(true);
  });

  test('the competency weight is 0 to 50%', () => {
    expect(rules.checkWeight(30)).toBe(30);
    expect(rules.checkWeight(0)).toBe(0);
    expect(() => rules.checkWeight(60)).toThrow(/0 to 50/);
  });
});

describe('a candidate\'s result', () => {
  test('the oral score is the average of the counted totals; the final weighs in the competency score', () => {
    const r = rules.resultFor(SHEET, 30, { competencyScore: 60 }, [scored(1, 50, 30), scored(2, 45, 30), scored(3, 48, 34)], 3);
    expect(r.scores.map((s) => s.total)).toEqual([80, 75, 82]);
    expect(r.oral).toBe(79);
    expect(r.panelDone).toBe(true);
    // 79 x 70% + 60 x 30% = 73.3
    expect(r.final).toBe(73.3);
    expect(r.outcome).toBe('Pass');
  });

  test('with no competency assessment the oral score is final', () => {
    const r = rules.resultFor(SHEET, 0, {}, [scored(1, 30, 30), scored(2, 30, 28)], 2);
    expect(r.final).toBe(59);
    expect(r.outcome).toBe('Fail');
  });

  test('the final score waits for the competency score', () => {
    const r = rules.resultFor(SHEET, 30, { competencyScore: null }, [scored(1, 50, 30), scored(2, 50, 30)], 2);
    expect(r.oral).toBe(80);
    expect(r.final).toBeNull();
  });

  test('drafts and panelists who stood down do not count; one score is not enough', () => {
    const r = rules.resultFor(SHEET, 0, {}, [scored(1, 50, 30), scored(2, 10, 10, { submitted: false }), scored(3, 0, 0, { conflict: true, submitted: false })], 3);
    expect(r.counted).toBe(1);
    expect(r.insufficient).toBe(true);
    expect(r.oral).toBeNull();
    expect(r.panelDone).toBe(false);
  });

  test('the panel is done when everyone has submitted or stood down', () => {
    const r = rules.resultFor(SHEET, 0, {}, [scored(1, 50, 30), scored(2, 50, 30), { panelistId: 3, name: 3, submitted: false, conflict: true, marks: {} }], 3);
    expect(r.panelDone).toBe(true);
  });

  // UAT, 14 Dec 2026: no limit on how far apart the totals may be, no review.
  test('totals far apart still give a result - no review, no limit', () => {
    const r = rules.resultFor(SHEET, 0, {}, [scored(1, 60, 40), scored(2, 10, 10)], 2); // 100 and 20
    expect(r.spread).toBe(80);
    expect(r.final).toBe(60);
    expect(r).not.toHaveProperty('needsReview');
  });

  test('a review confirmed before the change is kept for the report', () => {
    const r = rules.resultFor(SHEET, 0, { panelReviewedAt: new Date() }, [scored(1, 55, 35), scored(2, 40, 30)], 2);
    expect(r.reviewed).toBe(true);
    expect(r.final).toBe(80);
  });

  test('the panel is done when every scoring panelist has scored - the secretary does not score', () => {
    // Three panelists, one of them the secretary: two scorers.
    expect(rules.resultFor(SHEET, 0, {}, [scored(1, 50, 30), scored(2, 50, 30)], 2).panelDone).toBe(true);
    expect(rules.resultFor(SHEET, 0, {}, [scored(1, 50, 30)], 2).panelDone).toBe(false);
  });

  test('70 passes, below is not successful', () => {
    expect(rules.verdictFor(70)).toBe('Shortlist');
    expect(rules.verdictFor(69.9)).toBe('Reject');
  });

  test('ranked by final score, ties share a rank', () => {
    const rows = rules.rank([{ final: 70 }, { final: 85 }, { final: 70 }, { final: null }, { final: 60 }]);
    expect(rows.map((r) => r.rank)).toEqual([2, 1, 2, undefined, 4]);
  });
});
