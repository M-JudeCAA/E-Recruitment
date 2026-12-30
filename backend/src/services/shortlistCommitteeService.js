const crypto = require('crypto');
const { AppError } = require('../utils/errorResponse');
const { levelsIn, yearsIn } = require('../utils/screeningSuggestions');
const { MINIMUM_DEGREE_CLASS_LABELS } = require('../utils/educationOptions');

// The shortlisting committee's rules - pure functions, no database.
//
// A committee (never HR staff) rates every screened applicant on the
// vacancy's criteria. Two ways of scoring, kept per exercise
// (ShortlistExercise.scoring) so a closed exercise keeps the results it
// closed with:
//
// Scoring 2 (agreed 3 Dec 2026, the current one):
//   - Essential criteria are Met or Not met; Desirable ones 0-5 (0 = not
//     held), credited at rating / 5.
//   - Essential criteria share 70 points and desirable ones 30, each in
//     proportion to its weight (1-5): a criterion's points are its weight /
//     its group's total weight x 70 (or 30).
//   - An essential criterion counts as Met only when the committee agrees:
//     every counted rater voted the same, or the chair ruled. ANY
//     disagreement (or fewer than MIN_RATERS counted votes) makes it
//     Disputed: it goes to the committee's joint review at moderation,
//     where members may change their own vote (with a reason, kept) and
//     the chair rules on what is still split.
//   - Desirable points are the average of the counted ratings x the
//     criterion's points / 5.
//   - Score = essential points + desirable points (0-100). Pass mark
//     PASS_MARK (70): Passed at or above it, Failed below - so a missed
//     essential criterion worth 30 points or less can be made up by
//     desirable points, one worth more cannot ("must be met").
//   - Ranked by result (Passed > Disputed > Failed), then score, then
//     years of experience.
//
// Scoring 1 (exercises closed before then): Essential Met / Partly met /
// Not met, Desirable 1-5, bands by majority vote (Unanimous > Majority >
// Disputed > NotQualified), then a weighted consensus score, agreement and
// experience - see computeResultsV1.
//
// Applicants equal on everything share a rank, and the interview shortlist
// takes everyone tied at the cut line, so nobody is dropped by chance.
// Only ratings of members who have submitted count, and an applicant needs
// at least MIN_RATERS of them for the committee's view to stand - with fewer
// (conflicts, or members who never submitted) every essential criterion goes
// to the chair, rather than one person deciding alone.

const NOT_MET = 0;
const PARTLY = 1; // scoring 1 only
const MET = 2;
const ESSENTIAL_LABELS = { [NOT_MET]: 'Not met', [PARTLY]: 'Partly met', [MET]: 'Met' };
const SCORING = 2; // what a new exercise uses
const ESSENTIAL_SHARE = 70;
const DESIRABLE_SHARE = 30;
const PASS_MARK = 70;
const DESIRABLE_MAX = 5;
const BAND_ORDER = { Unanimous: 1, Majority: 2, Disputed: 3, NotQualified: 4 };
const BAND_ORDER_V2 = { Passed: 1, Disputed: 2, Failed: 3 };
const QUALIFIED_BANDS = ['Unanimous', 'Majority', 'Passed'];
const MAX_CRITERIA = 40;
const LABEL_MAX = 600; // UAT, 14 Dec 2026 (was 300)
// A criterion's weight, 1 (light) to 5 (heavy); a new one starts at 5.
const DEFAULT_WEIGHT = 5;
const MIN_MEMBERS = 3;
const MIN_RATERS = 2;

const EDUCATION_LABELS = {
  OLevel: 'O-Level', ALevel: 'A-Level', Certificate: 'Certificate', Diploma: 'Diploma', Bachelors: "Bachelor's degree",
  Postgraduate: 'Postgraduate diploma', Masters: "Master's degree", PhD: 'PhD'
};

function newId() {
  return crypto.randomBytes(6).toString('hex');
}

function asList(value) {
  return Array.isArray(value) ? value : [];
}

// Whether an essential requirement in the advert's words asks for what the
// system check autoKey already checks: the same education level, or the
// same years of experience.
// An advert line that is only the age limit ("Age: 40 years or below").
const AGE_WORDING = /\b(age|aged)\b/i;

function sameRequirement(autoKey, text, vacancy) {
  if (autoKey === 'education') return levelsIn(text).includes(vacancy.minimumEducationLevel);
  if (autoKey === 'experience') return yearsIn(text) === vacancy.minimumExperienceYears;
  return false;
}

// An advert's alternatives come through as separate lines ("A Bachelor's
// degree ... with 8 years' experience OR", "A Diploma ... with 15 years'
// experience"): rated apart, an applicant holding one would be Not met on the
// other. A line ending in OR, or one starting with it, is joined to its
// neighbour so the alternatives make one criterion (UAT, 14 Dec 2026).
const ENDS_WITH_OR = /\bor\s*[,;:.-]*\s*$/i;
const STARTS_WITH_OR = /^\s*or\b/i;

function joinAlternatives(lines) {
  const out = [];
  let joinNext = false;
  for (const raw of lines) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const text = raw.trim();
    if (out.length && (joinNext || STARTS_WITH_OR.test(text))) out[out.length - 1] = `${out[out.length - 1]} ${text}`;
    else out.push(text);
    joinNext = ENDS_WITH_OR.test(text);
  }
  return out;
}

/**
 * The assessment sheet a new exercise starts from, built from the vacancy's
 * own person specification. autoKey links a criterion to the matching
 * automated check (screeningService.evaluateEssentialCriteria), shown to
 * raters as a reference; question links a desirable criterion to the
 * candidate's answer to that desirable question.
 */
function defaultCriteria(vacancy) {
  const list = [];
  const add = (kind, label, extra = {}) => list.push({ id: newId(), kind, label, weight: DEFAULT_WEIGHT, ...extra });

  if (vacancy.minimumEducationLevel) {
    add('Essential', `Minimum qualification: ${EDUCATION_LABELS[vacancy.minimumEducationLevel] || vacancy.minimumEducationLevel}`
      + `${vacancy.preferredFieldOfStudy ? ` (relevant field, e.g. ${vacancy.preferredFieldOfStudy})` : ''}`, { autoKey: 'education' });
  }
  if (vacancy.minimumExperienceYears) {
    add('Essential', `At least ${vacancy.minimumExperienceYears} year(s) of relevant experience`, { autoKey: 'experience' });
  }
  // No age criterion: an age limit is checked from the date of birth (and the
  // NIN filed as evidence) when the application is submitted, so nobody over
  // it reaches the committee - rating it again would only add noise.
  const hasAgeLimit = Boolean(vacancy.minimumAge || vacancy.maximumAge);
  if (vacancy.minimumFlyingHours) add('Essential', `At least ${vacancy.minimumFlyingHours} flying hours`, { autoKey: 'flyingHours' });
  if (vacancy.minimumDegreeClass) add('Essential', `A bachelor's degree of at least ${MINIMUM_DEGREE_CLASS_LABELS[vacancy.minimumDegreeClass] || vacancy.minimumDegreeClass}`, { autoKey: 'degreeClass' });
  for (const g of asList(vacancy.requiredExamGrades)) {
    add('Essential', `${g.level === 'OLevel' ? 'O-Level' : 'A-Level'} ${g.subject}: ${g.minGrade} or better`, { autoKey: `examGrade-${g.id}` });
  }
  for (const text of joinAlternatives(asList(vacancy.essentialRequirements))) {
    if (typeof text !== 'string' || !text.trim()) continue;
    if (hasAgeLimit && AGE_WORDING.test(text) && !/[a-z]{4,}/i.test(text.replace(AGE_WORDING, '').replace(/\b(years?|below|under|above|over|not|more|less|than|and|or|between)\b/gi, ''))) continue;
    // The advert's own words for a requirement the system already checks
    // ("A Bachelor's degree in HRM", "3 years' experience in HR") replace the
    // system's wording rather than counting it twice.
    const same = list.find((c) => c.autoKey && !c.fromAdvert && sameRequirement(c.autoKey, text, vacancy));
    if (same) Object.assign(same, { label: text.trim(), fromAdvert: true });
    else add('Essential', text.trim());
  }
  for (const q of asList(vacancy.desirableRequirements)) {
    if (q?.text?.trim()) add('Desirable', q.text.trim(), { question: q.id });
  }
  if (vacancy.preferredFieldOfStudy && !vacancy.minimumEducationLevel) {
    add('Desirable', `Qualification in ${vacancy.preferredFieldOfStudy}`);
  }
  // The requisition's Desirable items (postgraduate study, membership of a
  // professional body) as well as the skills and knowledge.
  for (const text of [...asList(vacancy.desirableQualifications), ...asList(vacancy.specialSkills), ...asList(vacancy.generalKnowledge)]) {
    if (typeof text === 'string' && text.trim() && !list.some((c) => c.label.toLowerCase() === text.trim().toLowerCase())) add('Desirable', text.trim());
  }
  return list.map(({ fromAdvert, ...c }) => c);
}

/**
 * Validates HR's edited sheet. Keeps each existing criterion's id (and its
 * link to an automated check or question), generates ids for new ones.
 */
function normalizeCriteria(input) {
  if (!Array.isArray(input) || input.length === 0) throw new AppError('Add at least one criterion', 400);
  if (input.length > MAX_CRITERIA) throw new AppError(`At most ${MAX_CRITERIA} criteria`, 400);
  const seen = new Set();
  const list = input.map((c, i) => {
    const kind = c?.kind;
    if (!['Essential', 'Desirable'].includes(kind)) throw new AppError(`Criterion ${i + 1}: choose Essential or Desirable`, 400);
    const label = typeof c.label === 'string' ? c.label.trim() : '';
    if (label.length < 3 || label.length > LABEL_MAX) throw new AppError(`Criterion ${i + 1}: describe it in 3 to ${LABEL_MAX} characters`, 400);
    const weight = c.weight == null || c.weight === '' ? DEFAULT_WEIGHT : Number(c.weight);
    if (!Number.isInteger(weight) || weight < 1 || weight > 5) throw new AppError(`Criterion ${i + 1}: weight must be a whole number from 1 to 5`, 400);
    let id = typeof c.id === 'string' && /^[a-z0-9]{6,24}$/i.test(c.id) ? c.id : newId();
    if (seen.has(id)) id = newId();
    seen.add(id);
    const row = { id, kind, label, weight };
    if (typeof c.autoKey === 'string') row.autoKey = c.autoKey;
    if (typeof c.question === 'string') row.question = c.question;
    return row;
  });
  if (!list.some((c) => c.kind === 'Essential')) throw new AppError('Add at least one Essential criterion', 400);
  return list;
}

// Checks one rating value against its criterion's scale: scoring 2 -
// Essential Met / Not met, Desirable 0-5; scoring 1 - Essential Met / Partly
// met / Not met, Desirable 1-5.
function validRating(criterion, value, scoring = SCORING) {
  if (!Number.isInteger(value)) return false;
  if (scoring === 1) return criterion.kind === 'Essential' ? value >= NOT_MET && value <= MET : value >= 1 && value <= 5;
  return criterion.kind === 'Essential' ? value === MET || value === NOT_MET : value >= 0 && value <= DESIRABLE_MAX;
}

/**
 * What each criterion is worth under scoring 2, for the assessment sheet:
 * { points: { [criterionId]: points }, mustMeet: [ids], canMiss: [ids] } -
 * an essential criterion worth more than the whole desirable share can't be
 * made up by desirable points (mustMeet); one worth less can (canMiss).
 */
// Each criterion's exact worth - scores are added up from these, so three
// essentials of 23.33... make 70, not 3 x 23.3 = 69.9. Rounded only to show.
function exactPoints(criteria) {
  const list = asList(criteria);
  const total = (kind) => list.filter((c) => c.kind === kind).reduce((s, c) => s + (c.weight || DEFAULT_WEIGHT), 0);
  const essentialWeight = total('Essential');
  const desirableWeight = total('Desirable');
  const points = {};
  for (const c of list) {
    const [share, weight] = c.kind === 'Essential' ? [ESSENTIAL_SHARE, essentialWeight] : [DESIRABLE_SHARE, desirableWeight];
    points[c.id] = weight ? share * (c.weight || DEFAULT_WEIGHT) / weight : 0;
  }
  return points;
}

function sheetPoints(criteria) {
  const list = asList(criteria);
  const exact = exactPoints(list);
  const points = Object.fromEntries(Object.entries(exact).map(([id, p]) => [id, round(p, 1)]));
  const essentials = list.filter((c) => c.kind === 'Essential');
  return {
    points,
    mustMeet: essentials.filter((c) => exact[c.id] > DESIRABLE_SHARE).map((c) => c.id),
    canMiss: essentials.filter((c) => exact[c.id] <= DESIRABLE_SHARE).map((c) => c.id)
  };
}

// `count` of `ids` drawn at random (a partial Fisher-Yates shuffle).
function sample(ids, count, random) {
  const pool = [...ids];
  for (let i = 0; i < count; i += 1) {
    const j = i + Math.floor(random() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count);
}

/**
 * Who rates whom. Every member rates the calibration set (calibrationCount
 * applicants drawn at random, so it isn't just the earliest to apply) so
 * their standards can be compared; each remaining applicant goes to
 * ratersPerApplicant members, always the ones with the lightest load so far.
 * With no more members than raters needed, everyone rates everyone.
 *
 * Returns [{ memberId, applicationId, calibration }].
 */
function planAssignments(applicationIds, memberIds, { ratersPerApplicant = 3, calibrationCount = 10, random = Math.random } = {}) {
  const raters = Math.min(Math.max(ratersPerApplicant, 1), memberIds.length);
  const everyoneRatesAll = raters >= memberIds.length;
  const calibrationSize = Math.min(Math.max(calibrationCount, 0), applicationIds.length);
  const calibration = new Set(everyoneRatesAll ? applicationIds : sample(applicationIds, calibrationSize, random));
  const load = new Map(memberIds.map((id) => [id, 0]));
  const plan = [];

  applicationIds.forEach((applicationId, i) => {
    if (calibration.has(applicationId)) {
      for (const memberId of memberIds) {
        plan.push({ memberId, applicationId, calibration: !everyoneRatesAll });
        load.set(memberId, load.get(memberId) + 1);
      }
      return;
    }
    // Lightest load first; ties broken by rotating the starting member so
    // the same people don't always pair up.
    const chosen = memberIds
      .map((memberId, idx) => ({ memberId, load: load.get(memberId), order: (idx - i + memberIds.length * 1000) % memberIds.length }))
      .sort((a, b) => a.load - b.load || a.order - b.order)
      .slice(0, raters);
    for (const { memberId } of chosen) {
      plan.push({ memberId, applicationId, calibration: false });
      load.set(memberId, load.get(memberId) + 1);
    }
  });
  return plan;
}

const round = (n, dp) => Math.round(n * 10 ** dp) / 10 ** dp;
const mean = (values) => values.reduce((s, v) => s + v, 0) / values.length;

/**
 * Scoring 1: one applicant's result on one criterion. ratings: the counted
 * raters' values; decision: the chair's ruling, if any.
 */
function criterionResult(criterion, ratings, decision, { raterCount = ratings.length } = {}) {
  const n = ratings.length;
  if (criterion.kind === 'Desirable') {
    return {
      id: criterion.id, kind: 'Desirable', raters: n,
      consensus: n ? mean(ratings.map((v) => (v - 1) / 4)) : 0,
      agreement: n ? 1 - (Math.max(...ratings) - Math.min(...ratings)) / 4 : null,
      average: n ? round(mean(ratings), 2) : null
    };
  }
  const counts = { met: 0, partly: 0, notMet: 0 };
  ratings.forEach((v) => { if (v === MET) counts.met += 1; else if (v === PARTLY) counts.partly += 1; else counts.notMet += 1; });
  let outcome;
  const tooFewRaters = raterCount < MIN_RATERS;
  if (decision) outcome = decision.outcome;
  else if (tooFewRaters) outcome = 'Disputed';
  else if (n > 0 && counts.met > n / 2) outcome = 'Met';
  else if (n > 0 && counts.notMet > n / 2) outcome = 'NotMet';
  else outcome = 'Disputed';
  return {
    id: criterion.id, kind: 'Essential', raters: n, counts, outcome,
    unanimous: !decision && !tooFewRaters && n > 0 && counts.met === n,
    tooFewRaters,
    decidedByChair: Boolean(decision),
    consensus: n ? mean(ratings.map((v) => v / 2)) : 0,
    agreement: n ? Math.max(counts.met, counts.partly, counts.notMet) / n : null
  };
}

/**
 * Scoring 2: one applicant's result on one criterion. ratings: the counted
 * raters' values on the scale (a scoring 1 "Partly met" left over from
 * before is no vote); decision: the chair's ruling, if any. credit is the
 * share of the criterion's points earned (0-1).
 */
function criterionResultV2(criterion, ratings, decision) {
  if (criterion.kind === 'Desirable') {
    const valid = ratings.filter((v) => Number.isInteger(v) && v >= 0 && v <= DESIRABLE_MAX);
    const average = valid.length ? mean(valid) : null;
    return { id: criterion.id, kind: 'Desirable', raters: valid.length, average: average == null ? null : round(average, 2), credit: average == null ? 0 : average / DESIRABLE_MAX };
  }
  const votes = ratings.filter((v) => v === MET || v === NOT_MET);
  const counts = { met: votes.filter((v) => v === MET).length, notMet: votes.filter((v) => v === NOT_MET).length };
  const tooFewRaters = votes.length < MIN_RATERS;
  let outcome;
  if (decision) outcome = decision.outcome;
  else if (tooFewRaters) outcome = 'Disputed';
  else if (counts.met === votes.length) outcome = 'Met';
  else if (counts.notMet === votes.length) outcome = 'NotMet';
  else outcome = 'Disputed';
  return {
    id: criterion.id, kind: 'Essential', raters: votes.length, counts, outcome,
    unanimous: !decision && outcome !== 'Disputed',
    tooFewRaters,
    decidedByChair: Boolean(decision),
    credit: outcome === 'Met' ? 1 : 0
  };
}

function rankRows(rows, key) {
  const compare = (x, y) => {
    const a = key(x); const b = key(y);
    for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return a[i] - b[i];
    return 0;
  };
  rows.sort((x, y) => compare(x, y) || x.applicationId - y.applicationId);
  // Competition ranking: 1, 2, 2, 4 - ties share a rank.
  rows.forEach((r, i) => { r.rank = i > 0 && compare(rows[i - 1], r) === 0 ? rows[i - 1].rank : i + 1; });
  return rows;
}

/**
 * Scoring 2. Returns rows sorted by rank: { applicationId, band (Passed |
 * Disputed | Failed), consensus (Unanimous | Ruled, null while disputed),
 * score, essentialPoints, desirablePoints, passMark, experienceYears, rank,
 * raterCount, criteria: [...criterionResultV2], disputed: [criterionId] }.
 * While an item is disputed it earns nothing, so the score shown is what is
 * settled so far.
 */
function computeResultsV2(criteria, applicants, decisions = []) {
  const decisionOf = new Map(decisions.map((d) => [`${d.applicationId}|${d.criterionId}`, d]));
  const points = exactPoints(criteria);
  const rows = applicants.map((a) => {
    const counted = a.ratings.filter((r) => r.memberSubmitted && !r.conflict);
    const results = criteria.map((c) => criterionResultV2(
      c,
      counted.map((r) => r.values[c.id]).filter((v) => Number.isInteger(v)),
      decisionOf.get(`${a.applicationId}|${c.id}`)
    ));
    const sum = (kind) => criteria.reduce((s, c, i) => s + (c.kind === kind ? points[c.id] * results[i].credit : 0), 0);
    const essentialPoints = round(sum('Essential'), 1);
    const desirablePoints = round(sum('Desirable'), 1);
    // From the exact points: the score shown, and the pass mark is judged on it.
    const score = round(sum('Essential') + sum('Desirable'), 1);
    const essentials = results.filter((r) => r.kind === 'Essential');
    const disputed = essentials.filter((r) => r.outcome === 'Disputed').map((r) => r.id);
    const band = disputed.length ? 'Disputed' : score >= PASS_MARK ? 'Passed' : 'Failed';
    return {
      applicationId: a.applicationId,
      band,
      consensus: disputed.length ? null : essentials.some((r) => r.decidedByChair) ? 'Ruled' : 'Unanimous',
      score, essentialPoints, desirablePoints, passMark: PASS_MARK,
      agreement: null,
      experienceYears: round(a.experienceYears || 0, 1),
      raterCount: counted.length,
      criteria: results,
      disputed
    };
  });
  return rankRows(rows, (r) => [BAND_ORDER_V2[r.band], -r.score, -r.experienceYears]);
}

/**
 * Ranks the pool with the exercise's way of scoring (options.scoring, the
 * current one by default).
 *
 * applicants: [{ applicationId, experienceYears, ratings: [{ memberSubmitted,
 *   conflict, values: { [criterionId]: number } }] }] - one ratings entry per
 *   assignment.
 * decisions: [{ applicationId, criterionId, outcome }]
 *
 * Returns rows sorted by rank: { applicationId, band, score, agreement,
 * experienceYears, rank, raterCount, criteria: [...criterionResult],
 * disputed: [criterionId] }.
 */
function computeResults(criteria, applicants, decisions = [], { scoring = SCORING } = {}) {
  return scoring === 1 ? computeResultsV1(criteria, applicants, decisions) : computeResultsV2(criteria, applicants, decisions);
}

// Scoring 1 - exercises closed before 3 Dec 2026 keep these results.
function computeResultsV1(criteria, applicants, decisions = []) {
  const decisionOf = new Map(decisions.map((d) => [`${d.applicationId}|${d.criterionId}`, d]));
  const totalWeight = criteria.reduce((s, c) => s + c.weight, 0) || 1;

  const rows = applicants.map((a) => {
    const counted = a.ratings.filter((r) => r.memberSubmitted && !r.conflict);
    const results = criteria.map((c) => criterionResult(
      c,
      counted.map((r) => r.values[c.id]).filter((v) => Number.isInteger(v)),
      decisionOf.get(`${a.applicationId}|${c.id}`),
      { raterCount: counted.length }
    ));
    const essentials = results.filter((r) => r.kind === 'Essential');
    let band;
    if (essentials.some((r) => r.outcome === 'NotMet')) band = 'NotQualified';
    else if (essentials.some((r) => r.outcome === 'Disputed')) band = 'Disputed';
    else if (essentials.every((r) => r.unanimous)) band = 'Unanimous';
    else band = 'Majority';

    const score = 100 * criteria.reduce((s, c, i) => s + c.weight * results[i].consensus, 0) / totalWeight;
    const agreements = results.map((r) => r.agreement).filter((v) => v != null);
    return {
      applicationId: a.applicationId,
      band,
      score: round(score, 1),
      agreement: agreements.length ? round(mean(agreements), 2) : 0,
      experienceYears: round(a.experienceYears || 0, 1),
      raterCount: counted.length,
      criteria: results,
      disputed: essentials.filter((r) => r.outcome === 'Disputed').map((r) => r.id)
    };
  });

  return rankRows(rows, (r) => [BAND_ORDER[r.band], -r.score, -r.agreement, -r.experienceYears]);
}

/**
 * The interview shortlist from the committee's order: the top `count`
 * qualified applicants, plus anyone tied with the last of them. rows need
 * { applicationId, band, rank }. Returns application ids in rank order.
 */
function shortlistFromResults(rows, count, positionsRequired = 1) {
  const qualified = rows.filter((r) => QUALIFIED_BANDS.includes(r.band)).sort((a, b) => a.rank - b.rank);
  if (qualified.length === 0) throw new AppError('The committee found no applicant qualified', 422);
  const minimum = Math.min(positionsRequired, qualified.length);
  if (!Number.isInteger(count) || count < minimum) {
    throw new AppError(`Interview at least ${minimum} candidate(s) - the number of posts, or every qualified applicant if there are fewer`, 400);
  }
  if (count > qualified.length) throw new AppError(`Only ${qualified.length} applicant(s) were found qualified`, 400);
  const cutRank = qualified[count - 1].rank;
  return qualified.filter((r) => r.rank <= cutRank).map((r) => r.applicationId);
}

module.exports = {
  NOT_MET, PARTLY, MET, ESSENTIAL_LABELS, BAND_ORDER, BAND_ORDER_V2, QUALIFIED_BANDS, MIN_MEMBERS, MIN_RATERS,
  SCORING, ESSENTIAL_SHARE, DESIRABLE_SHARE, PASS_MARK, DESIRABLE_MAX,
  defaultCriteria,
  joinAlternatives,
  LABEL_MAX,
  DEFAULT_WEIGHT, normalizeCriteria, validRating, sheetPoints, planAssignments, criterionResult, criterionResultV2,
  computeResults, computeResultsV1, computeResultsV2, shortlistFromResults
};
