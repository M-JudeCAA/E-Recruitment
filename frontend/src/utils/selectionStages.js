// Cut-off stages (15 Dec 2026) - mirrors backend
// services/selectionStageService.js: how a stage's results become pass/fail.
// Keep the two in step (and their tests).
//
// A stage (a written test, a practical, a medical) sits between EXCO's
// approval of the interview shortlist and the interviews. It is scored out of
// 100 or fit / unfit; its results come from a panel on their links (the
// average of their submitted marks; fit only when every one says fit) or from
// HR off the signed sheet; the cut-off is a pass mark or the top N (ties at
// the line all go on). Absent fails.

export const MAX_STAGES = 6;

export const KIND_LABELS = { Scored: 'Scored out of 100', FitUnfit: 'Fit / unfit (e.g. a medical)' };
export const RECORDER_LABELS = { Panel: 'A panel, each on their own link', HR: 'HR, from the signed result sheet' };
export const STATUS_LABELS = { Setup: 'Being set up', Recording: 'Recording results', Closed: 'Waiting for EXCO', Decided: 'Decided by EXCO' };

const round1 = (n) => Math.round(n * 10) / 10;

/** A mark: 0 to 100, one decimal - or null when not a valid mark. */
export function readMark(value) {
  const raw = String(value ?? '').trim();
  const n = Number(raw);
  if (raw === '' || !Number.isFinite(n) || n < 0 || n > 100) return null;
  return round1(n);
}

/** What is wrong with a stage's set-up, in words - or '' when it is fine. */
export function stageProblem(form) {
  if (String(form.name || '').trim().length < 2) return 'Give the stage a name - e.g. Written test, Practical, Medical';
  if (form.kind === 'FitUnfit') return '';
  if ((form.rule || 'PassMark') === 'PassMark') {
    const n = Number(form.passMark);
    return Number.isInteger(n) && n >= 1 && n <= 100 ? '' : 'The pass mark must be a whole number from 1 to 100';
  }
  const n = Number(form.topN);
  return Number.isInteger(n) && n >= 1 && n <= 500 ? '' : 'Say how many go on - a whole number, 1 or more';
}

/** Whether a candidate's result is in (a mark or fit/unfit, or absent). */
export const hasResult = (stage, r) => Boolean(r.absent) || (stage.kind === 'FitUnfit' ? r.fit != null : r.mark != null);

/**
 * Outcome per result by the stage's rule: rows [{ applicationId, mark, fit,
 * absent }] -> { result: Map id -> 'Pass' | 'Fail', ranks: Map id -> rank }.
 */
export function outcomes(stage, rows) {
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

/** "Pass mark 60 out of 100", "The top 5 go on ...", "Fit / unfit ...". */
export function ruleText(stage) {
  if (stage.kind === 'FitUnfit') return 'Fit / unfit - those found fit go on';
  return stage.rule === 'TopN' ? `The top ${stage.topN} go on (ties at the line all go on)` : `Pass mark ${stage.passMark} out of 100`;
}

/** A candidate's result in words: "72.5", "Fit", "Unfit", "Absent", "-". */
export function resultText(stage, r) {
  if (r.absent) return 'Absent';
  if (stage.kind === 'FitUnfit') return r.fit == null ? '-' : r.fit ? 'Fit' : 'Unfit';
  return r.mark == null ? '-' : String(r.mark);
}
