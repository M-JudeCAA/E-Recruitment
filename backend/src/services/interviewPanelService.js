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
// them. When the counted totals are more than REVIEW_GAP apart the panel
// reviews the result: panelists see each other's marks (they do anyway,
// once all have submitted), may change their own with a reason (kept), and
// the chair - or the secretary, if the chair stood down for that candidate
// - confirms it before the panel can close.
//
// Final score = oral x (100 - competencyWeight)% + competency x competencyWeight%,
// competency being the assessment score HR enters (0 = oral only). PASS_MARK
// or more passes ("Shortlist"); anything less is not successful ("Reject" -
// decided 8 Dec 2026: no Hold for panel-scored interviews).

const TOTAL_MARKS = 100;
const PASS_MARK = 70;
const REVIEW_GAP = 15;
const MIN_SCORES = 2;
const MIN_PANELISTS = 3;
const MAX_CRITERIA = 15;
const DEFAULT_COMPETENCY_WEIGHT = 30;
const MAX_COMPETENCY_WEIGHT = 50;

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
    const label = String(c?.label || '').trim().slice(0, 300);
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

/** The final score, or null while the competency score is missing. */
function finalScore(oral, competency, competencyWeight) {
  if (oral == null) return null;
  if (!competencyWeight) return round1(oral);
  if (competency == null) return null;
  return round1((oral * (100 - competencyWeight) + competency * competencyWeight) / 100);
}

/**
 * One candidate's result from the panel's scores.
 * scores: [{ panelistId, name, submitted, conflict, marks }]
 * round: { competencyScore, panelReviewedAt, panelReviewRequiredAt }
 * Returns { scores (with totals), counted, oral, spread, needsReview,
 * reviewed, panelDone, insufficient, competency, final, outcome }.
 * panelDone: every panelist who hasn't stood down has submitted.
 */
function resultFor(criteria, competencyWeight, round, scores, panelistCount) {
  const withTotals = scores.map((s) => ({ ...s, total: totalOf(criteria, s.marks) }));
  const counted = withTotals.filter((s) => s.submitted && !s.conflict);
  const stoodDown = withTotals.filter((s) => s.conflict).length;
  const oral = counted.length >= MIN_SCORES ? round1(counted.reduce((sum, s) => sum + s.total, 0) / counted.length) : null;
  const totals = counted.map((s) => s.total);
  const spread = totals.length >= 2 ? round1(Math.max(...totals) - Math.min(...totals)) : 0;
  const reviewed = Boolean(round.panelReviewedAt);
  const panelDone = panelistCount != null && counted.length > 0 && counted.length + stoodDown >= panelistCount;
  // A review, once started (panelReviewRequiredAt), lasts until the chair
  // confirms - a panelist's change bringing the totals closer doesn't end it.
  const needsReview = counted.length >= MIN_SCORES && (spread > REVIEW_GAP || Boolean(round.panelReviewRequiredAt)) && !reviewed;
  const competency = round.competencyScore ?? null;
  const final = needsReview ? null : finalScore(oral, competency, competencyWeight);
  return {
    scores: withTotals,
    counted: counted.length,
    oral,
    spread,
    flagged: counted.length >= MIN_SCORES && spread > REVIEW_GAP,
    needsReview,
    reviewed,
    panelDone,
    insufficient: counted.length < MIN_SCORES,
    competency,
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
  TOTAL_MARKS, PASS_MARK, REVIEW_GAP, MIN_SCORES, MIN_PANELISTS, MAX_CRITERIA, DEFAULT_COMPETENCY_WEIGHT, MAX_COMPETENCY_WEIGHT,
  defaultCriteria, normalizeCriteria, validMark, complete, totalOf, checkWeight, finalScore, resultFor, rank, verdictFor
};
