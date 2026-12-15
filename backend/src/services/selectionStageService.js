const { AppError } = require('../utils/errorResponse');

// Cut-off stages (15 Dec 2026) - the rules, kept apart from the request
// handling (selectionStageController, stagePanelController) so they can be
// tested on their own and mirrored in the frontend (utils/selectionStages.js).
//
// A stage sits between EXCO's approval of the interview shortlist and the
// interviews: a written test, a practical, a medical. Each is
//   kind       Scored (a mark out of 100) or FitUnfit (a medical)
//   recordedBy Panel (assessors, each on their own link; the mark is the
//              average of their submitted marks, fit only when every one
//              of them says fit) or HR (from the signed result sheet)
//   rule       PassMark (passMark or more passes) or TopN (the topN highest
//              marks pass, ties at the line all pass) - Scored stages only
// A candidate marked absent fails. Stages run one at a time, in order.

const MAX_STAGES = 6;
const MIN_ASSESSORS = 1;
const KINDS = ['Scored', 'FitUnfit'];
const RECORDERS = ['Panel', 'HR'];
const RULES = ['PassMark', 'TopN'];

const round1 = (n) => Math.round(n * 10) / 10;

/** Checks and tidies a stage's set-up from HR. Throws a 400 AppError. */
function normalizeStage(input = {}, existing = {}) {
  const merged = { ...existing, ...input };
  const name = String(merged.name || '').trim().slice(0, 120);
  if (name.length < 2) throw new AppError('Give the stage a name - e.g. Written test, Practical, Medical', 400);
  const kind = merged.kind || 'Scored';
  if (!KINDS.includes(kind)) throw new AppError('A stage is scored out of 100, or fit / unfit', 400);
  const recordedBy = merged.recordedBy || 'HR';
  if (!RECORDERS.includes(recordedBy)) throw new AppError('Say who records the results: a panel on their links, or HR from the signed sheet', 400);
  if (kind === 'FitUnfit') return { name, kind, recordedBy, rule: null, passMark: null, topN: null };
  const rule = merged.rule || 'PassMark';
  if (!RULES.includes(rule)) throw new AppError('Choose the cut-off: a pass mark, or the top N', 400);
  if (rule === 'PassMark') {
    const passMark = Number(merged.passMark);
    if (!Number.isInteger(passMark) || passMark < 1 || passMark > 100) throw new AppError('The pass mark must be a whole number from 1 to 100', 400);
    return { name, kind, recordedBy, rule, passMark, topN: null };
  }
  const topN = Number(merged.topN);
  if (!Number.isInteger(topN) || topN < 1 || topN > 500) throw new AppError('Say how many go on - a whole number, 1 or more', 400);
  return { name, kind, recordedBy, rule, passMark: null, topN };
}

/** A mark: 0 to 100, one decimal - or null when not a valid mark. */
function readMark(value) {
  const raw = String(value ?? '').trim();
  const n = Number(raw);
  if (raw === '' || !Number.isFinite(n) || n < 0 || n > 100) return null;
  return round1(n);
}

/** A fit/unfit answer: true, false, or null when not given. */
function readFit(value) {
  if (value === true || value === 'true' || value === 'fit' || value === 'Fit') return true;
  if (value === false || value === 'false' || value === 'unfit' || value === 'Unfit') return false;
  return null;
}

/**
 * A panel stage's result for one candidate from the assessors' marks
 * ([{ mark, fit, submittedAt }]): { mark, fit, submitted, done } - done once
 * every assessor has submitted.
 */
function panelResult(stage, marks, assessorCount) {
  const submitted = marks.filter((m) => m.submittedAt);
  const done = assessorCount > 0 && submitted.length >= assessorCount;
  if (stage.kind === 'FitUnfit') {
    return { fit: submitted.length ? submitted.every((m) => m.fit === true) : null, mark: null, submitted: submitted.length, done };
  }
  const values = submitted.map((m) => m.mark).filter((m) => m != null);
  return { mark: values.length ? round1(values.reduce((s, v) => s + v, 0) / values.length) : null, fit: null, submitted: submitted.length, done };
}

/** Whether a candidate's result is in (a mark or fit/unfit, or absent). */
const hasResult = (stage, r) => Boolean(r.absent) || (stage.kind === 'FitUnfit' ? r.fit != null : r.mark != null);

/**
 * Outcome per result by the stage's rule: rows [{ applicationId, mark, fit,
 * absent }] -> Map applicationId -> 'Pass' | 'Fail'. Also the rank of each
 * scored result (highest first, ties share it).
 */
function outcomes(stage, rows) {
  const result = new Map();
  const ranks = new Map();
  if (stage.kind === 'FitUnfit') {
    for (const r of rows) result.set(r.applicationId, !r.absent && r.fit === true ? 'Pass' : 'Fail');
    return { result, ranks };
  }
  const scored = rows.filter((r) => !r.absent && r.mark != null).sort((a, b) => b.mark - a.mark);
  let last = null;
  let lastRank = 0;
  scored.forEach((r, i) => {
    const rank = last != null && r.mark === last ? lastRank : i + 1;
    ranks.set(r.applicationId, rank);
    last = r.mark;
    lastRank = rank;
  });
  for (const r of rows) {
    if (r.absent || r.mark == null) { result.set(r.applicationId, 'Fail'); continue; }
    const pass = stage.rule === 'TopN' ? ranks.get(r.applicationId) <= stage.topN : r.mark >= stage.passMark;
    result.set(r.applicationId, pass ? 'Pass' : 'Fail');
  }
  return { result, ranks };
}

/** "Pass mark 60", "Top 5 go on", "Fit / unfit". */
function ruleText(stage) {
  if (stage.kind === 'FitUnfit') return 'Fit / unfit - those found fit go on';
  return stage.rule === 'TopN' ? `The top ${stage.topN} go on (ties at the line all go on)` : `Pass mark ${stage.passMark} out of 100`;
}

module.exports = {
  MAX_STAGES, MIN_ASSESSORS, KINDS, RECORDERS, RULES,
  normalizeStage, readMark, readFit, panelResult, hasResult, outcomes, ruleText
};
