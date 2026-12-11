// Shared wording for the shortlisting committee (backend
// shortlistCommitteeService.js has the rules; sheetPoints mirrors it -
// change both together, with tests/utils/shortlistCommittee.test.js).
//
// Two ways of scoring, per exercise (`scoring`): 2 since 3 Dec 2026 -
// essential criteria Met / Not met sharing 70 points, desirable 0-5 sharing
// 30, pass mark 70; 1 for exercises closed before - Met / Partly met / Not
// met, desirable 1-5, bands by majority.

export const SCORING = 2;
export const ESSENTIAL_SHARE = 70;
export const DESIRABLE_SHARE = 30;
export const PASS_MARK = 70;

export const BAND_LABELS = {
  Passed: 'Passed',
  Failed: 'Below the pass mark',
  Disputed: 'Disputed',
  // Scoring 1
  Unanimous: 'Qualified - unanimous',
  Majority: 'Qualified - majority',
  NotQualified: 'Not qualified'
};

export const QUALIFIED_BANDS = ['Passed', 'Unanimous', 'Majority'];

export const CONSENSUS_LABELS = { Unanimous: 'Unanimous', Ruled: 'Settled by the chair' };

export const STAGE_LABELS = {
  Setup: 'Setting up',
  Rating: 'Rating open',
  Moderation: 'Moderation',
  Closed: 'Closed'
};

// Essential criteria: 0 not met, 2 met (1 partly met, scoring 1 only).
const ESSENTIAL_V1 = [{ value: 2, label: 'Met' }, { value: 1, label: 'Partly met' }, { value: 0, label: 'Not met' }];
const ESSENTIAL_V2 = [{ value: 2, label: 'Met' }, { value: 0, label: 'Not met' }];
export function essentialOptions(scoring = SCORING) {
  return scoring === 1 ? ESSENTIAL_V1 : ESSENTIAL_V2;
}
export const ESSENTIAL_LABELS = { 2: 'Met', 1: 'Partly met', 0: 'Not met' };

// Desirable criteria: 0-5 (scoring 1: 1-5).
const DESIRABLE_V1 = { 1: 'Poor', 2: 'Fair', 3: 'Good', 4: 'Strong', 5: 'Outstanding' };
const DESIRABLE_V2 = { 0: 'Not held', 1: 'Very weak', 2: 'Weak', 3: 'Fair', 4: 'Good', 5: 'Excellent' };
export function desirableLabels(scoring = SCORING) {
  return scoring === 1 ? DESIRABLE_V1 : DESIRABLE_V2;
}
export function desirableValues(scoring = SCORING) {
  return scoring === 1 ? [1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5];
}

export function ratingLabel(criterion, value, scoring = SCORING) {
  if (value == null) return '—';
  if (criterion.kind === 'Essential') return ESSENTIAL_LABELS[value] || '—';
  const label = desirableLabels(scoring)[value];
  return label ? `${value} - ${label}` : '—';
}

const round1 = (n) => Math.round(n * 10) / 10;

/**
 * What each criterion is worth under scoring 2 - its weight's share of 70
 * (essential) or 30 (desirable). { points: { [id]: points }, mustMeet: [ids]
 * (essential, worth more than 30 - desirable points can never make it up),
 * canMiss: [ids] }. Criteria without an id use their index.
 */
export function sheetPoints(criteria) {
  const list = criteria || [];
  const keyOf = (c, i) => c.id || `#${i}`;
  const total = (kind) => list.filter((c) => c.kind === kind).reduce((s, c) => s + (Number(c.weight) || 1), 0);
  const essentialWeight = total('Essential');
  const desirableWeight = total('Desirable');
  const exact = {};
  list.forEach((c, i) => {
    const [share, weight] = c.kind === 'Essential' ? [ESSENTIAL_SHARE, essentialWeight] : [DESIRABLE_SHARE, desirableWeight];
    exact[keyOf(c, i)] = weight ? share * (Number(c.weight) || 1) / weight : 0;
  });
  // Shown to one decimal; the API adds up the exact points, so three essentials of 23.3 still make 70.
  const points = Object.fromEntries(Object.entries(exact).map(([k, p]) => [k, round1(p)]));
  const essentials = list.map((c, i) => [c, keyOf(c, i)]).filter(([c]) => c.kind === 'Essential');
  return {
    points,
    mustMeet: essentials.filter(([, k]) => exact[k] > DESIRABLE_SHARE).map(([, k]) => k),
    canMiss: essentials.filter(([, k]) => exact[k] <= DESIRABLE_SHARE).map(([, k]) => k)
  };
}

export const formatPoints = (n) => (n == null ? '—' : Number.isInteger(n) ? String(n) : n.toFixed(1));
