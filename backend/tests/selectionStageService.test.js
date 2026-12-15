const rules = require('../src/services/selectionStageService');

// Cut-off stages (15 Dec 2026): a pass mark or the top N, or fit / unfit;
// a panel's mark is the average of its assessors' submitted marks.

describe('setting up a stage', () => {
  test('a scored stage with a pass mark, or the top N', () => {
    expect(rules.normalizeStage({ name: ' Written test ', passMark: 60 })).toEqual({
      name: 'Written test', kind: 'Scored', recordedBy: 'HR', rule: 'PassMark', passMark: 60, topN: null
    });
    expect(rules.normalizeStage({ name: 'Practical', recordedBy: 'Panel', rule: 'TopN', topN: 5 })).toEqual({
      name: 'Practical', kind: 'Scored', recordedBy: 'Panel', rule: 'TopN', passMark: null, topN: 5
    });
  });

  test('a medical is fit / unfit - no cut-off to set', () => {
    expect(rules.normalizeStage({ name: 'Medical', kind: 'FitUnfit', rule: 'TopN', topN: 3 })).toEqual({
      name: 'Medical', kind: 'FitUnfit', recordedBy: 'HR', rule: null, passMark: null, topN: null
    });
  });

  test('refuses what makes no sense', () => {
    expect(() => rules.normalizeStage({ name: '' })).toThrow(/name/);
    expect(() => rules.normalizeStage({ name: 'Test', passMark: 0 })).toThrow(/1 to 100/);
    expect(() => rules.normalizeStage({ name: 'Test', rule: 'TopN', topN: 0 })).toThrow(/how many/);
    expect(() => rules.normalizeStage({ name: 'Test', recordedBy: 'Robot', passMark: 50 })).toThrow(/who records/);
  });

  test('a change keeps what it doesn\'t touch', () => {
    const stage = { name: 'Written test', kind: 'Scored', recordedBy: 'HR', rule: 'PassMark', passMark: 60, topN: null };
    expect(rules.normalizeStage({ passMark: 55 }, stage)).toEqual({ ...stage, passMark: 55 });
  });
});

describe('outcomes', () => {
  const rows = [
    { applicationId: 1, mark: 80 }, { applicationId: 2, mark: 60 }, { applicationId: 3, mark: 60 },
    { applicationId: 4, mark: 59.9 }, { applicationId: 5, mark: null, absent: true }
  ];

  test('a pass mark: that mark or more passes; absent fails', () => {
    const { result } = rules.outcomes({ kind: 'Scored', rule: 'PassMark', passMark: 60 }, rows);
    expect(Object.fromEntries(result)).toEqual({ 1: 'Pass', 2: 'Pass', 3: 'Pass', 4: 'Fail', 5: 'Fail' });
  });

  test('the top N: ties at the line all go on', () => {
    const { result, ranks } = rules.outcomes({ kind: 'Scored', rule: 'TopN', topN: 2 }, rows);
    expect(Object.fromEntries(ranks)).toEqual({ 1: 1, 2: 2, 3: 2, 4: 4 });
    expect(Object.fromEntries(result)).toEqual({ 1: 'Pass', 2: 'Pass', 3: 'Pass', 4: 'Fail', 5: 'Fail' });
  });

  test('fit / unfit: only the fit go on', () => {
    const { result } = rules.outcomes({ kind: 'FitUnfit' }, [{ applicationId: 1, fit: true }, { applicationId: 2, fit: false }, { applicationId: 3, absent: true }]);
    expect(Object.fromEntries(result)).toEqual({ 1: 'Pass', 2: 'Fail', 3: 'Fail' });
  });
});

describe('a panel stage', () => {
  test('the mark is the average of the submitted marks; done once every assessor has submitted', () => {
    const stage = { kind: 'Scored' };
    const marks = [{ mark: 70, submittedAt: new Date() }, { mark: 61, submittedAt: new Date() }, { mark: 10, submittedAt: null }];
    expect(rules.panelResult(stage, marks, 3)).toEqual({ mark: 65.5, fit: null, submitted: 2, done: false });
    expect(rules.panelResult(stage, marks.slice(0, 2), 2).done).toBe(true);
  });

  test('fit only when every assessor says fit', () => {
    const now = new Date();
    expect(rules.panelResult({ kind: 'FitUnfit' }, [{ fit: true, submittedAt: now }, { fit: true, submittedAt: now }], 2).fit).toBe(true);
    expect(rules.panelResult({ kind: 'FitUnfit' }, [{ fit: true, submittedAt: now }, { fit: false, submittedAt: now }], 2).fit).toBe(false);
  });
});

test('marks and fit answers as typed', () => {
  expect(rules.readMark('72.46')).toBe(72.5);
  expect(rules.readMark('101')).toBeNull();
  expect(rules.readFit('fit')).toBe(true);
  expect(rules.readFit('false')).toBe(false);
  expect(rules.readFit('')).toBeNull();
  expect(rules.ruleText({ kind: 'Scored', rule: 'TopN', topN: 4 })).toMatch(/top 4/);
});
