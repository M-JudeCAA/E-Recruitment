const crypto = require('crypto');
const { AppError } = require('../utils/errorResponse');

// Interview scoring in the system (UAT, 8 Dec 2026) - the rules, kept apart
// from the request handling (interviewPanelController, interviewPanelistController)
// so they can be tested on their own and mirrored in the frontend
// (frontend/src/utils/interviewPanel.js).
//
// The score sheet: criteria [{ id, label, maxMarks }] whose marks add up to
// 100, like UCAA's paper score sheet. Each panelist gives each candidate
// marks from 0 to the criterion's maximum; their total is out of 100.
//
// A candidate's oral score is the average of the counted totals - panelists
// who submitted and didn't stand down - and needs at least MIN_SCORES of
// them. No limit on how far apart the panelists' totals may be, and no
// review of far-apart totals (UAT, 14 Dec 2026 - the review of 8 Dec is
// gone): a panelist may still change their own submitted marks until the
// panel closes, with a reason that is kept and printed on the report.
//
// The secretary is administrative (UAT, 14 Dec 2026): named on the panel and
// the report, but scores nobody. The panel needs MIN_PANELISTS who score.
//
// The final interview can have other assessments besides the oral (15 Dec
// 2026) - named, e.g. a psychometric test or a practical: [{ id, label,
// weight }], each a share (%) of the final mark, at most MAX_COMPETENCY_WEIGHT
// together; the oral has the rest. The secretary (or HR) enters each
// candidate's mark (0-100) for each, with the signed result sheet.
// Final score = oral x oral share% + each assessment's mark x its share%
// (no assessments = oral only). Panels from before had one "competency
// assessment" (competencyWeight), read as such by assessmentsOf. PASS_MARK
// or more passes ("Shortlist"); anything less is not successful ("Reject" -
// decided 8 Dec 2026: no Hold for panel-scored interviews).

const TOTAL_MARKS = 100;
const PASS_MARK = 70;
const MIN_SCORES = 2;
const MIN_PANELISTS = 3;
const MAX_CRITERIA = 15;
const DEFAULT_COMPETENCY_WEIGHT = 30;
const MAX_COMPETENCY_WEIGHT = 50; // the assessments' shares together
const MAX_ASSESSMENTS = 5;
const LEGACY_ID = 'competency';

const round1 = (n) => Math.round(n * 10) / 10;
const newId = () => `c${crypto.randomBytes(4).toString('hex')}`;

/** The starting score sheet - HR edits it before scoring opens. */
function defaultCriteria() {
  return [
    ['Technical knowledge and understanding of the job', 30],
    ['Relevant experience and achievements', 20],
    ['Communication and presentation', 15],
    ['Problem solving and judgement', 15],
    ['Leadership and teamwork', 10],
    ['Integrity, attitude and motivation', 10]
  ].map(([label, maxMarks], i) => ({ id: `c${i + 1}`, label, maxMarks }));
}

/** Checks and tidies a score sheet from HR. Throws a 400 AppError. */
function normalizeCriteria(input) {
  if (!Array.isArray(input) || input.length === 0) throw new AppError('Add at least one criterion to the score sheet', 400);
  if (input.length > MAX_CRITERIA) throw new AppError(`The score sheet can have at most ${MAX_CRITERIA} criteria`, 400);
  const seen = new Set();
  const criteria = input.map((c) => {
    const label = String(c?.label || '').trim().slice(0, 600);
    if (label.length < 2) throw new AppError('Every criterion needs a name', 400);
    const maxMarks = Number(c?.maxMarks);
    if (!Number.isInteger(maxMarks) || maxMarks < 1 || maxMarks > TOTAL_MARKS) {
      throw new AppError(`"${label}": marks must be a whole number from 1 to ${TOTAL_MARKS}`, 400);
    }
    let id = typeof c?.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(c.id) ? c.id : newId();
    while (seen.has(id)) id = newId();
    seen.add(id);
    return { id, label, maxMarks };
  });
  const total = criteria.reduce((sum, c) => sum + c.maxMarks, 0);
  if (total !== TOTAL_MARKS) throw new AppError(`The marks must add up to ${TOTAL_MARKS} - they add up to ${total} now`, 400);
  return criteria;
}

/** A mark is 0 to the criterion's maximum, in steps of half a mark. */
function validMark(criterion, value) {
  const n = Number(value);
  return value !== null && value !== '' && Number.isFinite(n) && n >= 0 && n <= criterion.maxMarks && Number.isInteger(n * 2);
}

/** Every criterion marked. */
function complete(criteria, marks) {
  return criteria.every((c) => validMark(c, marks?.[c.id]));
}

function totalOf(criteria, marks) {
  return round1(criteria.reduce((sum, c) => sum + (validMark(c, marks?.[c.id]) ? Number(marks[c.id]) : 0), 0));
}

function checkWeight(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > MAX_COMPETENCY_WEIGHT) {
    throw new AppError(`The competency assessment's weight must be a whole number from 0 to ${MAX_COMPETENCY_WEIGHT}%`, 400);
  }
  return n;
}

/** The starting assessments of a new panel: one competency assessment at 30%. */
const defaultAssessments = () => [{ id: LEGACY_ID, label: 'Competency assessment', weight: DEFAULT_COMPETENCY_WEIGHT }];

/** A panel's assessments besides the oral - from competencyWeight on panels from before. */
function assessmentsOf(panel) {
  if (Array.isArray(panel?.assessments)) return panel.assessments;
  const w = Number(panel?.competencyWeight) || 0;
  return w > 0 ? [{ id: LEGACY_ID, label: 'Competency assessment', weight: w }] : [];
}

/** The assessments' shares together (the oral has the rest). */
const assessmentsShare = (assessments) => (assessments || []).reduce((sum, a) => sum + a.weight, 0);

/** Checks and tidies the assessments from the sheet editor. Throws a 400 AppError. */
function normalizeAssessments(input) {
  if (input == null) return [];
  if (!Array.isArray(input)) throw new AppError('The assessments must be a list', 400);
  if (input.length > MAX_ASSESSMENTS) throw new AppError(`The final interview can have at most ${MAX_ASSESSMENTS} assessments besides the oral`, 400);
  const seen = new Set();
  const names = new Set();
  const list = input.map((a) => {
    const label = String(a?.label || '').trim().slice(0, 120);
    if (label.length < 2) throw new AppError('Every assessment needs a name', 400);
    if (names.has(label.toLowerCase())) throw new AppError(`"${label}" is listed twice`, 400);
    names.add(label.toLowerCase());
    const weight = Number(a?.weight);
    if (!Number.isInteger(weight) || weight < 1 || weight > MAX_COMPETENCY_WEIGHT) {
      throw new AppError(`"${label}": its share must be a whole number from 1 to ${MAX_COMPETENCY_WEIGHT}%`, 400);
    }
    let id = typeof a?.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(a.id) ? a.id : `a${crypto.randomBytes(4).toString('hex')}`;
    while (seen.has(id)) id = `a${crypto.randomBytes(4).toString('hex')}`;
    seen.add(id);
    return { id, label, weight };
  });
  const total = assessmentsShare(list);
  if (total > MAX_COMPETENCY_WEIGHT) {
    throw new AppError(`The assessments can count for at most ${MAX_COMPETENCY_WEIGHT}% of the final mark together - they add up to ${total}% now`, 400);
  }
  return list;
}

/**
 * The marks entered for a round: { [assessmentId]: { mark, sheetUrl,
 * sheetName, by, at } } - the single competency score of before read as
 * the 'competency' assessment.
 */
function marksOf(round) {
  const stored = round?.assessmentMarks && typeof round.assessmentMarks === 'object' ? { ...round.assessmentMarks } : {};
  if (!stored[LEGACY_ID] && round?.competencyScore != null) {
    stored[LEGACY_ID] = {
      mark: round.competencyScore, sheetUrl: round.competencySheetUrl || null, sheetName: round.competencySheetName || null, at: round.competencyRecordedAt || null
    };
  }
  return stored;
}

/** A mark for an assessment: 0 to 100, one decimal. Null when not a valid mark. */
function readAssessmentMark(value) {
  const raw = String(value ?? '').trim();
  const n = Number(raw);
  if (raw === '' || !Number.isFinite(n) || n < 0 || n > 100) return null;
  return round1(n);
}

/**
 * The final score, or null while an assessment's mark is missing.
 * marks: { [assessmentId]: number|null }.
 */
function finalScore(oral, marks, assessments) {
  if (oral == null) return null;
  const list = assessments || [];
  if (list.length === 0) return round1(oral);
  if (list.some((a) => marks?.[a.id] == null)) return null;
  const share = assessmentsShare(list);
  return round1((oral * (100 - share) + list.reduce((sum, a) => sum + marks[a.id] * a.weight, 0)) / 100);
}

/**
 * One candidate's result from the panel's scores.
 * scores: [{ panelistId, name, submitted, conflict, marks }]
 * round: { assessmentMarks, panelReviewedAt }
 * scorerCount: how many panelists score this candidate (the secretary
 * doesn't). Returns { scores (with totals), counted, oral, spread, reviewed,
 * panelDone, insufficient, assessmentMarks ({ id: mark|null }),
 * missingAssessments (labels), final, outcome }. panelDone: every
 * scoring panelist who hasn't stood down has submitted. reviewed: a review
 * confirmed before 14 Dec 2026, kept for the report.
 */
function resultFor(criteria, assessments, round, scores, scorerCount) {
  const withTotals = scores.map((s) => ({ ...s, total: totalOf(criteria, s.marks) }));
  const counted = withTotals.filter((s) => s.submitted && !s.conflict);
  const stoodDown = withTotals.filter((s) => s.conflict).length;
  const oral = counted.length >= MIN_SCORES ? round1(counted.reduce((sum, s) => sum + s.total, 0) / counted.length) : null;
  const totals = counted.map((s) => s.total);
  const spread = totals.length >= 2 ? round1(Math.max(...totals) - Math.min(...totals)) : 0;
  const reviewed = Boolean(round.panelReviewedAt);
  const panelDone = scorerCount != null && counted.length > 0 && counted.length + stoodDown >= scorerCount;
  const entered = marksOf(round);
  const assessmentMarks = Object.fromEntries((assessments || []).map((a) => [a.id, entered[a.id]?.mark ?? null]));
  const final = finalScore(oral, assessmentMarks, assessments);
  return {
    scores: withTotals,
    counted: counted.length,
    oral,
    spread,
    reviewed,
    panelDone,
    insufficient: counted.length < MIN_SCORES,
    assessmentMarks,
    missingAssessments: (assessments || []).filter((a) => assessmentMarks[a.id] == null).map((a) => a.label),
    final,
    outcome: final == null ? null : final >= PASS_MARK ? 'Pass' : 'Fail'
  };
}

/** Ranks results with a final score: highest first, ties share a rank. */
function rank(rows) {
  const scored = rows.filter((r) => r.final != null).sort((a, b) => b.final - a.final);
  let last = null;
  let lastRank = 0;
  scored.forEach((r, i) => {
    r.rank = last != null && r.final === last ? lastRank : i + 1;
    last = r.final;
    lastRank = r.rank;
  });
  return rows;
}

/** The verdict written onto the round at close. */
const verdictFor = (final) => (final >= PASS_MARK ? 'Shortlist' : 'Reject');

module.exports = {
  TOTAL_MARKS, PASS_MARK, MIN_SCORES, MIN_PANELISTS, MAX_CRITERIA, DEFAULT_COMPETENCY_WEIGHT, MAX_COMPETENCY_WEIGHT, MAX_ASSESSMENTS,
  defaultCriteria, normalizeCriteria, validMark, complete, totalOf, checkWeight, finalScore, resultFor, rank, verdictFor,
  defaultAssessments, assessmentsOf, assessmentsShare, normalizeAssessments, marksOf, readAssessmentMark
};
