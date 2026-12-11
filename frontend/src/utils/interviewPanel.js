// Interview scoring in the system (UAT, 8 Dec 2026) - mirrors the backend's
// services/interviewPanelService.js: marks per criterion adding up to 100,
// the oral score the average of the panelists' totals, a review when they
// are more than REVIEW_GAP apart, the final score weighed with the
// competency assessment, PASS_MARK passes. Change both together.

export const TOTAL_MARKS = 100;
export const PASS_MARK = 70;
export const REVIEW_GAP = 15;
export const MAX_COMPETENCY_WEIGHT = 50;

const round1 = (n) => Math.round(n * 10) / 10;

/** A mark is 0 to the criterion's maximum, in half marks. */
export function validMark(criterion, value) {
  if (value === null || value === undefined || value === '') return false;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= criterion.maxMarks && Number.isInteger(n * 2);
}

export function totalOf(criteria, marks) {
  return round1((criteria || []).reduce((sum, c) => sum + (validMark(c, marks?.[c.id]) ? Number(marks[c.id]) : 0), 0));
}

export const complete = (criteria, marks) => (criteria || []).every((c) => validMark(c, marks?.[c.id]));

/** What the sheet's marks add up to, and whether that is right. */
export function sheetTotal(criteria) {
  const total = (criteria || []).reduce((sum, c) => sum + (Number(c.maxMarks) || 0), 0);
  return { total, ok: total === TOTAL_MARKS };
}

/** The final score, or null while the competency score is missing. */
export function finalScore(oral, competency, competencyWeight) {
  if (oral == null) return null;
  if (!competencyWeight) return round1(oral);
  if (competency == null) return null;
  return round1((oral * (100 - competencyWeight) + competency * competencyWeight) / 100);
}

export const formatScore = (n) => (n == null ? '-' : String(round1(n)));

// The panel's review: one change of marks is a row per criterion, all with
// the same panelist and reason - shown once, with the marks it changed.
export function groupChanges(changes = []) {
  const groups = [];
  for (const c of changes) {
    const at = c.at || c.changedAt || '';
    const last = groups[groups.length - 1];
    if (last && last.name === c.name && last.reason === c.reason && last.at === at) last.marks.push(c);
    else groups.push({ name: c.name, reason: c.reason, at, marks: [c] });
  }
  return groups;
}
