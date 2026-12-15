// Interview scoring in the system (UAT, 8 Dec 2026) - mirrors the backend's
// services/interviewPanelService.js: marks per criterion adding up to 100,
// the oral score the average of the panelists' totals (no review of far
// apart totals since 14 Dec 2026), the final score weighed with the
// final interview's other assessments (named, each a share of the final
// mark, at most 50% together - 15 Dec 2026), PASS_MARK passes. Change both together.

export const TOTAL_MARKS = 100;
export const PASS_MARK = 70;

export const MAX_COMPETENCY_WEIGHT = 50; // the other assessments' shares together
export const MAX_ASSESSMENTS = 5;

/** The assessments' shares together (the oral has the rest). */
export const assessmentsShare = (assessments) => (assessments || []).reduce((sum, a) => sum + (Number(a.weight) || 0), 0);

/** What is wrong with the assessments as the editor has them, in words - or ''. */
export function assessmentsProblem(assessments) {
  const list = assessments || [];
  if (list.length > MAX_ASSESSMENTS) return `At most ${MAX_ASSESSMENTS} assessments besides the oral.`;
  const names = new Set();
  for (const a of list) {
    const label = String(a.label || '').trim();
    if (label.length < 2) return 'Every assessment needs a name.';
    if (names.has(label.toLowerCase())) return `"${label}" is listed twice.`;
    names.add(label.toLowerCase());
    const w = Number(a.weight);
    if (!Number.isInteger(w) || w < 1 || w > MAX_COMPETENCY_WEIGHT) return `"${label}": its share must be a whole number from 1 to ${MAX_COMPETENCY_WEIGHT}%.`;
  }
  const total = assessmentsShare(list);
  if (total > MAX_COMPETENCY_WEIGHT) return `The assessments can count for at most ${MAX_COMPETENCY_WEIGHT}% of the final mark together - they add up to ${total}% now.`;
  return '';
}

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

/**
 * Where the score sheet first goes over 100, counting down the list: the row
 * whose marks take the running total past TOTAL_MARKS, the total there, and
 * the most that row could have (allowed) - or null while it is 100 or under.
 * The sheet shows its message on that row (UAT, 14 Dec 2026).
 */
export function overTotalAt(criteria) {
  let before = 0;
  const list = criteria || [];
  for (let i = 0; i < list.length; i += 1) {
    const marks = Number(list[i].maxMarks) || 0;
    if (before + marks > TOTAL_MARKS) return { index: i, total: before + marks, allowed: TOTAL_MARKS - before };
    before += marks;
  }
  return null;
}

/** The final score, or null while an assessment's mark is missing. marks: { [assessmentId]: number|null }. */
export function finalScore(oral, marks, assessments) {
  if (oral == null) return null;
  const list = assessments || [];
  if (list.length === 0) return round1(oral);
  if (list.some((a) => marks?.[a.id] == null)) return null;
  const share = assessmentsShare(list);
  return round1((oral * (100 - share) + list.reduce((sum, a) => sum + marks[a.id] * a.weight, 0)) / 100);
}

/** "Final score = oral interview 60% + Psychometric test 20% + Practical test 20%." */
export function finalScoreLine(assessments) {
  const list = assessments || [];
  if (list.length === 0) return 'No other assessments - the oral interview counts in full.';
  return `Final score = oral interview ${100 - assessmentsShare(list)}%${list.map((a) => ` + ${a.label || 'unnamed'} ${a.weight}%`).join('')}.`;
}

export const formatScore = (n) => (n == null ? '-' : String(round1(n)));

// Changes to submitted marks: one change is a row per criterion, all with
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
