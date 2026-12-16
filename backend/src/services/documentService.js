const prisma = require('../config/db');
const templates = require('./templateService');
const { describeSalary } = require('./offerService');
const { escapeHtml } = require('../utils/interviewFormat');
const { computeExperienceYears, highestEducationLevel } = require('./screeningService');
const { AppError } = require('../utils/errorResponse');
const panelRules = require('./interviewPanelService');
const stageRules = require('./selectionStageService');
const reservePool = require('./reservePoolService');
const signing = require('./reportSigningService');

// The printed documents: each loads its record, builds the placeholder
// values its template offers (config/documentTemplates.js), and renders it.
// Returns { title, html, vacancyId, applicationId, candidateIds } - the ids
// for the access log.

const TZ = () => process.env.APP_TIMEZONE || 'Africa/Kampala';
const SIGNATORY = 'Director Human Resource & Administration';
const EMPLOYMENT = { FixedTermContract: 'on a fixed-term contract', Secondment: 'on secondment', FullSecondment: 'on full secondment' };
const EDUCATION = { PhD: 'PhD', Masters: "Master's", Postgraduate: 'Postgraduate', Bachelors: "Bachelor's", Diploma: 'Diploma', Certificate: 'Certificate', ALevel: 'A Level', OLevel: 'O Level' };

const longDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: TZ() }) : '');
const time = (d) => (d ? new Date(d).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: TZ() }) : '');

function base(vacancy, candidate) {
  return {
    date: longDate(new Date()),
    candidateName: candidate?.fullName,
    candidateAddress: candidate?.location,
    jobTitle: vacancy.title,
    jobRef: vacancy.jobRef,
    department: vacancy.department?.name,
    signatoryTitle: SIGNATORY
  };
}

function list(items) {
  const rows = (items || []).map((c) => String(c).trim()).filter(Boolean);
  return rows.length ? `<ul>${rows.map((c) => `<li>${escapeHtml(c)}</li>`).join('')}</ul>` : '<p>None.</p>';
}

function offerContext(offer) {
  const { vacancy, candidate } = offer.application;
  return {
    ...base(vacancy, candidate),
    salary: describeSalary(offer),
    allowances: offer.allowances || 'none',
    employmentType: EMPLOYMENT[offer.employmentCategory] || '',
    contractTerm: offer.contractMonths ? `for ${offer.contractMonths} months` : '',
    startDate: longDate(offer.startDate),
    dutyStation: offer.dutyStation || vacancy.location,
    responseDeadline: longDate(offer.responseDeadline),
    acceptedDate: longDate(offer.decidedAt),
    conditionsList: list(Array.isArray(offer.conditions) ? offer.conditions : [])
  };
}

const APPLICATION_INCLUDE = { candidate: true, vacancy: { include: { department: true } } };

async function loadOffer(offerId) {
  const offer = await prisma.offer.findUnique({ where: { id: offerId }, include: { application: { include: APPLICATION_INCLUDE } } });
  if (!offer) throw new AppError('Offer not found', 404);
  if (offer.salaryAmount == null) throw new AppError('This offer has no terms recorded, so no letter can be made from it', 422);
  return offer;
}

function ids(application) {
  return { vacancyId: application.vacancyId, applicationId: application.id, candidateIds: [application.candidateId] };
}

async function offerLetter(offerId) {
  const offer = await loadOffer(offerId);
  const { title } = offer.application.vacancy;
  return {
    ...(await templates.render('offerLetter', offerContext(offer), `Offer of employment - ${offer.application.candidate.fullName} - ${title}`)),
    ...ids(offer.application)
  };
}

async function appointmentInstrument(offerId) {
  const offer = await loadOffer(offerId);
  if (offer.status !== 'Accepted') throw new AppError('The appointing instrument is made once the candidate has accepted the offer', 422);
  return {
    ...(await templates.render('appointmentInstrument', offerContext(offer), `Appointment - ${offer.application.candidate.fullName} - ${offer.application.vacancy.title}`)),
    ...ids(offer.application)
  };
}

async function interviewInvitation(interviewId) {
  const round = await prisma.interviewRound.findUnique({ where: { id: interviewId }, include: { application: { include: APPLICATION_INCLUDE } } });
  if (!round) throw new AppError('Interview not found', 404);
  if (!round.scheduledDate) throw new AppError('This interview has no date yet', 422);
  const venue = round.mode === 'Virtual' ? `online${round.meetingLink ? ` (${round.meetingLink})` : ''}`
    : round.mode === 'Phone' ? 'by phone - we will call you' : (round.location || 'the venue we will confirm');
  const { vacancy, candidate } = round.application;
  return {
    ...(await templates.render('interviewInvitation', {
      ...base(vacancy, candidate),
      interviewDate: longDate(round.scheduledDate), interviewTime: time(round.scheduledDate), venue,
      instructions: round.instructions || ''
    }, `Interview invitation - ${candidate.fullName} - ${vacancy.title}`)),
    ...ids(round.application)
  };
}

async function regretLetter(applicationId) {
  const application = await prisma.application.findUnique({ where: { id: applicationId }, include: APPLICATION_INCLUDE });
  if (!application) throw new AppError('Application not found', 404);
  if (application.status !== 'Rejected') throw new AppError('A regret letter is only for an application that was not successful', 422);
  return {
    ...(await templates.render('regretLetter', base(application.vacancy, application.candidate), `Regret letter - ${application.candidate.fullName} - ${application.vacancy.title}`)),
    ...ids(application)
  };
}

// The approved interview shortlist still waiting for EXCO (see
// excoShortlistController) - or, once none is waiting, everyone EXCO approved.
async function excoShortlist(vacancyId) {
  const vacancy = await prisma.vacancy.findUnique({ where: { id: vacancyId }, include: { department: true } });
  if (!vacancy) throw new AppError('Vacancy not found', 404);
  const select = {
    id: true, rank: true, candidateId: true, committeeRank: true, committeeScore: true,
    candidate: { select: { fullName: true, candidateType: true, education: { select: { qualificationLevel: true } }, workExperience: { select: { startDate: true, endDate: true } } } }
  };
  let rows = await prisma.application.findMany({
    where: { vacancyId, status: 'Shortlisted', excoApprovalId: null, interviewRounds: { none: {} } }, select, orderBy: [{ rank: 'asc' }, { id: 'asc' }]
  });
  if (rows.length === 0) {
    rows = await prisma.application.findMany({ where: { vacancyId, excoApprovalId: { not: null } }, select, orderBy: [{ rank: 'asc' }, { id: 'asc' }] });
  }
  if (rows.length === 0) throw new AppError('There is no approved interview shortlist for this vacancy yet', 422);
  const table = '<table><thead><tr><th>#</th><th>Candidate</th><th>Type</th><th>Highest qualification</th><th>Experience (years)</th><th>Committee rank</th><th>EXCO remarks</th></tr></thead><tbody>'
    + rows.map((a, i) => {
      const level = highestEducationLevel(a.candidate.education);
      return `<tr><td>${i + 1}</td><td>${escapeHtml(a.candidate.fullName)}</td><td>${escapeHtml(a.candidate.candidateType)}</td>`
        + `<td>${escapeHtml(EDUCATION[level] || level || '-')}</td><td>${Math.round(computeExperienceYears(a.candidate.workExperience) * 10) / 10}</td>`
        + `<td>${a.committeeRank ? `#${a.committeeRank}${a.committeeScore != null ? ` (${a.committeeScore})` : ''}` : '-'}</td><td>&nbsp;</td></tr>`;
    }).join('')
    + '</tbody></table>';
  return {
    ...(await templates.render('excoShortlist', {
      date: longDate(new Date()), jobTitle: vacancy.title, jobRef: vacancy.jobRef, department: vacancy.department?.name,
      positionsRequired: vacancy.positionsRequired, dutyStation: vacancy.location, salaryScale: vacancy.salaryScale, shortlistTable: table
    }, `Interview shortlist for EXCO - ${vacancy.jobRef}`)),
    vacancyId, applicationId: null, candidateIds: rows.map((a) => a.candidateId)
  };
}

const fmt = (n) => (n == null ? '-' : Number(n).toFixed(1).replace(/\.0$/, ''));
const e = (v) => escapeHtml(v == null ? '' : String(v));

function dateRange(dates) {
  const days = [...new Set(dates.filter(Boolean).map((d) => longDate(d)))];
  if (days.length === 0) return 'dates to be confirmed';
  return days.length === 1 ? days[0] : `${days[0]} to ${days[days.length - 1]}`;
}

// "the oral interview (60%), the psychometric test (20%) and the practical test (20%)".
function scoreParts(assessments, share) {
  if (!assessments.length) return 'the oral interview alone (100%)';
  const parts = [`the oral interview (${100 - share}%)`, ...assessments.map((a) => `the ${/^[A-Z][a-z]/.test(a.label) ? a.label.charAt(0).toLowerCase() + a.label.slice(1) : a.label} (${a.weight}%)`)];
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

// The oral interview report, from the closed interview panel's scores
// (interviewPanelController). Each panelist's total is shown beside the
// oral, competency and final scores, ranked; the recommendations follow
// the ranking: the top passes up to the number of positions are recommended
// for appointment, the other passes for the talent pool.
// A seat handed over (17 Dec 2026): ", handed over to B on 17 Dec 2026" on the
// member who left and ", took over from A" on who took their place.
function seatNotes(all) {
  const byId = new Map((all || []).map((m) => [m.id, m]));
  return (m) => {
    if (m.replacedAt) return `, handed over to ${e(byId.get(m.replacedById)?.name || 'another member')} on ${longDate(m.replacedAt)}`;
    if (m.replacesId && byId.has(m.replacesId)) return `, took over from ${e(byId.get(m.replacesId).name)}`;
    return '';
  };
}

async function interviewReport(vacancyId) {
  const vacancy = await prisma.vacancy.findUnique({ where: { id: vacancyId }, include: { department: { include: { directorate: true } } } });
  if (!vacancy) throw new AppError('Vacancy not found', 404);
  const panel = await prisma.interviewPanel.findUnique({
    where: { vacancyId },
    include: { panelists: { orderBy: [{ isChair: 'desc' }, { isSecretary: 'desc' }, { id: 'asc' }] } }
  });
  if (!panel) throw new AppError('This vacancy has no interview panel', 404);
  if (panel.status !== 'Closed') throw new AppError('The report is ready once the interview panel has closed', 422);
  const [rounds, exercise, excoShortlist] = await Promise.all([
    prisma.interviewRound.findMany({
      where: { panelId: panel.id, status: { not: 'Cancelled' } },
      include: { panelScores: { include: { changes: { orderBy: { changedAt: 'asc' } } } }, application: { select: { candidateId: true, candidate: { select: { fullName: true } } } } },
      orderBy: [{ scheduledDate: 'asc' }, { id: 'asc' }]
    }),
    prisma.shortlistExercise.findUnique({ where: { vacancyId }, select: { ratingOpenedAt: true, closedAt: true } }),
    prisma.excoShortlistApproval.findFirst({ where: { vacancyId }, orderBy: { uploadedAt: 'asc' }, select: { approvedOn: true, uploadedAt: true, excoReference: true } })
  ]);
  const held = rounds.filter((r) => r.status === 'Completed');
  const ranked = held.filter((r) => r.score != null).sort((a, b) => b.score - a.score);
  let lastScore = null;
  let lastRank = 0;
  const rankOf = new Map();
  ranked.forEach((r, i) => {
    const rk = lastScore != null && r.score === lastScore ? lastRank : i + 1;
    rankOf.set(r.id, rk);
    lastScore = r.score;
    lastRank = rk;
  });
  const passed = ranked.filter((r) => r.score >= panelRules.PASS_MARK);
  const appoint = passed.slice(0, vacancy.positionsRequired || 1);
  const pool = passed.slice(vacancy.positionsRequired || 1);
  const name = (r) => r.application.candidate.fullName;
  const seatNote = seatNotes(panel.panelists);
  const roleOf = (p) => `${p.isChair ? 'Chairperson' : p.isSecretary ? 'Secretary' : 'Member'}${seatNote(p)}`;
  // Who scored a candidate: a panelist who handed over counts only for what they submitted.
  const submittedBy = new Set(rounds.flatMap((r) => (r.panelScores || []).filter((s) => s.submittedAt || s.conflictAt).map((s) => s.panelistId)));
  const sitting = panel.panelists.filter((p) => !p.replacedAt || submittedBy.has(p.id));

  const panelTable = '<table><thead><tr><th>#</th><th>Name</th><th>Title</th><th>Role</th></tr></thead><tbody>'
    + panel.panelists.map((p, i) => `<tr><td>${i + 1}</td><td>${e(p.name)}</td><td>${e(p.title || '')}</td><td>${roleOf(p)}</td></tr>`).join('')
    + '</tbody></table>';
  const criteria = Array.isArray(panel.criteria) ? panel.criteria : [];
  const criteriaTable = '<table><thead><tr><th>#</th><th>Criterion</th><th>Marks</th></tr></thead><tbody>'
    + criteria.map((c, i) => `<tr><td>${i + 1}</td><td>${e(c.label)}</td><td>${c.maxMarks}</td></tr>`).join('')
    + `<tr><td></td><td><strong>Total</strong></td><td><strong>${panelRules.TOTAL_MARKS}</strong></td></tr></tbody></table>`;
  // The final interview's other assessments, a column each (15 Dec 2026).
  const assessments = panelRules.assessmentsOf(panel);
  const share = panelRules.assessmentsShare(assessments);
  // A column for each panelist who scores - not the secretary (UAT, 14 Dec
  // 2026), unless they scored before then.
  const scorers = sitting.filter((p) => !p.isSecretary || rounds.some((r) => (r.panelScores || []).some((s) => s.panelistId === p.id)));
  const head = ['Rank', 'Candidate', ...scorers.map((p) => e(p.name)), `Oral (average, ${100 - share}%)`, ...assessments.map((a) => `${e(a.label)} (${a.weight}%)`), 'Final score', 'Remark'];
  const totalBy = (r, p) => {
    const sc = r.panelScores.find((x) => x.panelistId === p.id);
    if (!sc) return '-';
    if (sc.conflictAt) return 'Stood down';
    return sc.submittedAt ? fmt(panelRules.totalOf(criteria, sc.marks)) : '-';
  };
  const order = [...ranked, ...held.filter((r) => r.score == null), ...rounds.filter((r) => r.status === 'NoShow')];
  const scoresTable = `<table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>`
    + order.map((r) => {
      if (r.status === 'NoShow') {
        return `<tr><td>-</td><td>${e(name(r))}</td><td colspan="${head.length - 3}">Did not attend</td><td>Absent</td></tr>`;
      }
      const remark = r.score == null ? '-' : r.score >= panelRules.PASS_MARK ? 'Passed' : 'Not successful';
      return `<tr><td>${rankOf.get(r.id) ?? '-'}</td><td>${e(name(r))}</td>${scorers.map((p) => `<td>${totalBy(r, p)}</td>`).join('')}`
        + `<td>${fmt(r.oralScore)}</td>${assessments.map((a) => `<td>${fmt(panelRules.marksOf(r)[a.id]?.mark)}</td>`).join('')}<td><strong>${fmt(r.score)}</strong></td><td>${remark}</td></tr>`;
    }).join('')
    + '</tbody></table>';

  const analysis = [];
  analysis.push(`<p>${passed.length} of the ${held.length} candidate(s) interviewed scored ${panelRules.PASS_MARK}% or more.</p>`);
  if (ranked[0]) {
    const gap = ranked[1] ? ` - ${fmt(ranked[0].score - ranked[1].score)} marks ahead of ${e(name(ranked[1]))} with ${fmt(ranked[1].score)}%` : '';
    analysis.push(`<p>${e(name(ranked[0]))} had the highest final score, ${fmt(ranked[0].score)}%${gap}.</p>`);
  }
  // Each change a panelist made to their submitted marks: who, their total
  // before and after, and why (one change of several marks is one line).
  const reviewChanges = (r) => r.panelScores.flatMap((sc) => {
    const panelist = panel.panelists.find((p) => p.id === sc.panelistId);
    const groups = [];
    for (const c of sc.changes || []) {
      const last = groups[groups.length - 1];
      if (last && last.reason === c.reason && +last.at === +c.changedAt) last.delta += Number(c.toValue) - Number(c.fromValue ?? 0);
      else groups.push({ reason: c.reason, at: c.changedAt, delta: Number(c.toValue) - Number(c.fromValue ?? 0) });
    }
    let total = panelRules.totalOf(criteria, sc.marks);
    const lines = [];
    for (const g of groups.reverse()) {
      lines.unshift(`${e(panelist?.name || 'A panelist')} changed their total from ${fmt(total - g.delta)} to ${fmt(total)}: ${e(g.reason)}`);
      total -= g.delta;
    }
    return lines;
  });
  // What the panel changed after scoring - and, on panels from before 14 Dec
  // 2026, the chair's note on a result the panel reviewed.
  const observed = held.filter((r) => r.panelReviewedAt || reviewChanges(r).length);
  const reviewNotes = observed.length
    ? '<p>Changes the panelists made to their submitted marks, and why:</p><ul>'
      + observed.map((r) => {
        const changes = reviewChanges(r);
        return `<li>${e(name(r))}${r.panelReviewedAt ? `: ${e(r.panelReviewNote)} (${e(r.panelReviewedBy)})` : ''}`
          + (changes.length ? `<ul>${changes.map((t) => `<li>${t}</li>`).join('')}</ul>` : '') + '</li>';
      }).join('') + '</ul>'
    : '<p>No panelist changed their marks after submitting them.</p>';
  const items = [];
  if (appoint.length) items.push(`That ${appoint.map((r) => `<strong>${e(name(r))}</strong> (${fmt(r.score)}%)`).join(', ')} be appointed to the position of ${e(vacancy.title)}.`);
  else items.push(`That the position of ${e(vacancy.title)} be re-advertised, as no candidate reached the pass mark of ${panelRules.PASS_MARK}%.`);
  const months = await reservePool.months();
  if (pool.length) items.push(`That ${pool.map((r) => `${e(name(r))} (${fmt(r.score)}%)`).join(', ')}, who also passed, be placed on the Directorate talent pool (the reserve list) for ${months} month${months === 1 ? '' : 's'} from the approval of the merit list, in the order of merit above.`);
  // The proposed merit list (15 Dec 2026): EXCO's decision on this report is
  // the approved merit list, in this order unless EXCO changes it.
  const merit = [...appoint, ...pool];
  const meritTable = merit.length
    ? '<p><strong>Proposed merit list</strong> - for EXCO’s approval. EXCO’s decision on this report is the approved merit list.</p>'
      + '<table><thead><tr><th>Rank</th><th>Candidate</th><th>Final score</th><th>List</th></tr></thead><tbody>'
      + merit.map((r, i) => `<tr><td>${i + 1}</td><td>${e(name(r))}</td><td>${fmt(r.score)}%</td><td>${i < appoint.length ? 'Primary - for appointment' : 'Reserve'}</td></tr>`).join('')
      + '</tbody></table>'
    : '';
  const recommendations = `${meritTable}<ol>${items.map((t) => `<li>${t}</li>`).join('')}</ol>`;
  // Every panelist signs (17 Dec 2026), on their link, once the panel closes.
  const signers = sitting.map((p) => ({ key: `interview:${p.id}`, name: p.name, role: roleOf(p) }));
  const signatureTable = signing.signatureTable(signers);
  const invited = rounds.length;
  const venues = [...new Set(rounds.map((r) => r.location || (r.mode && r.mode !== 'In-person' ? r.mode : null)).filter(Boolean))];

  return {
    ...(await templates.render('interviewReport', {
      date: longDate(new Date()), jobTitle: vacancy.title, jobRef: vacancy.jobRef, department: vacancy.department?.name,
      directorate: vacancy.department?.directorate?.name || 'UCAA', postingType: vacancy.postingType === 'Internal' ? 'internally' : 'externally',
      closingDate: longDate(vacancy.deadline), positionsRequired: vacancy.positionsRequired,
      shortlistingDates: exercise?.ratingOpenedAt ? `from ${dateRange([exercise.ratingOpenedAt, exercise.closedAt])}` : 'as recorded',
      excoShortlistApproval: excoShortlist ? `on ${longDate(excoShortlist.approvedOn || excoShortlist.uploadedAt)}${excoShortlist.excoReference ? ` (${excoShortlist.excoReference})` : ''}` : 'as recorded',
      interviewDates: dateRange(rounds.map((r) => r.scheduledDate)), venue: venues.join('; ') || 'UCAA Head Office',
      invited, attended: held.length, attendanceRate: invited ? Math.round((held.length / invited) * 100) : 0,
      oralWeight: 100 - share, competencyWeight: share, finalScoreParts: scoreParts(assessments, share), passMark: panelRules.PASS_MARK,
      panelTable, criteriaTable, scoresTable, analysis: analysis.join(''), reviewNotes, recommendations, signatureTable
    }, `Oral interview report - ${vacancy.jobRef}`)),
    vacancyId, applicationId: null, candidateIds: rounds.map((r) => r.application.candidateId), signers
  };
}

// The shortlisting report, from the closed shortlisting committee's ratings
// (shortlistCommitteeController.computeRanking - the same ranking the
// committee closed with). Exercises scored before 3 Dec 2026 (scoring 1)
// show their band and score instead of the essential/desirable points.
async function shortlistingReport(vacancyId) {
  // Required here: the committee's controller is only needed for this report.
  const { computeRanking, PAST_SHORTLIST } = require('../controllers/shortlistCommitteeController');
  const committeeModel = require('../models/shortlistCommitteeModel');
  const committee = require('./shortlistCommitteeService');
  const vacancy = await prisma.vacancy.findUnique({ where: { id: vacancyId }, include: { department: { include: { directorate: true } } } });
  if (!vacancy) throw new AppError('Vacancy not found', 404);
  const exercise = await committeeModel.findExerciseByVacancy(vacancyId);
  if (!exercise) throw new AppError('This vacancy has no shortlisting committee', 404);
  if (exercise.status !== 'Closed') throw new AppError('The report is ready once the shortlisting committee has closed', 422);

  const scoring = exercise.scoring || committee.SCORING;
  const v2 = scoring >= 2;
  const criteria = Array.isArray(exercise.criteria) ? exercise.criteria : [];
  const points = v2 ? committee.sheetPoints(criteria).points : {};
  const [{ rows }, received, shortlisted, changes] = await Promise.all([
    computeRanking(exercise),
    prisma.application.count({ where: { vacancyId, status: { not: 'Draft' } } }),
    prisma.application.findMany({
      where: { vacancyId, committeeRank: { not: null }, status: { in: ['ShortlistProposed', ...PAST_SHORTLIST] } },
      select: { id: true, committeeRank: true, candidate: { select: { fullName: true } } },
      orderBy: [{ committeeRank: 'asc' }, { id: 'asc' }]
    }),
    v2 ? committeeModel.findRatingChanges(exercise.id) : []
  ]);
  const ranked = [...rows].sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9));
  const passedRows = ranked.filter((r) => (v2 ? r.band === 'Passed' : committee.QUALIFIED_BANDS.includes(r.band)));
  const nameOf = new Map(ranked.map((r) => [r.applicationId, r.candidateName]));
  const criterionLabel = new Map(criteria.map((c) => [c.id, c.label]));
  const roleOf = (m) => (m.isChair ? 'Chairperson' : m.isSecretary ? 'Secretary' : 'Member');
  const BAND = { Passed: 'Passed', Failed: 'Not successful', Disputed: 'Disputed', Unanimous: 'Qualified (unanimous)', Majority: 'Qualified (majority)', NotQualified: 'Not qualified' };

  // Everyone who held a seat, those who handed over beside who took over (17 Dec 2026).
  const members = [...(exercise.members || []), ...(exercise.formerMembers || [])];
  const seatNote = seatNotes(members);
  const committeeTable = '<table><thead><tr><th>#</th><th>Name</th><th>Role</th></tr></thead><tbody>'
    + members.map((m, i) => `<tr><td>${i + 1}</td><td>${e(m.name)}${m.externalReason ? ' (from outside UCAA)' : ''}</td><td>${roleOf(m)}${seatNote(m)}</td></tr>`).join('')
    + '</tbody></table>';
  const criteriaTable = `<table><thead><tr><th>#</th><th>Criterion</th><th>Type</th>${v2 ? '<th>Points</th>' : '<th>Weight</th>'}</tr></thead><tbody>`
    + criteria.map((c, i) => `<tr><td>C${i + 1}</td><td>${e(c.label)}</td><td>${c.kind}</td><td>${v2 ? fmt(points[c.id]) : e(c.weight)}</td></tr>`).join('')
    + (v2 ? `<tr><td></td><td><strong>Total</strong></td><td></td><td><strong>${committee.ESSENTIAL_SHARE + committee.DESIRABLE_SHARE}</strong></td></tr>` : '')
    + '</tbody></table>';
  const resultsTable = v2
    ? '<table><thead><tr><th>Rank</th><th>Applicant</th><th>Essential (of 70)</th><th>Desirable (of 30)</th><th>Total</th><th>Result</th></tr></thead><tbody>'
      + ranked.map((r) => `<tr><td>${r.rank ?? '-'}</td><td>${e(r.candidateName)}</td><td>${fmt(r.essentialPoints)}</td><td>${fmt(r.desirablePoints)}</td>`
        + `<td><strong>${fmt(r.score)}</strong></td><td>${BAND[r.band] || e(r.band)}${r.consensus === 'Ruled' ? ' (chair ruled)' : ''}</td></tr>`).join('')
      + '</tbody></table>'
    : '<table><thead><tr><th>Rank</th><th>Applicant</th><th>Score</th><th>Result</th></tr></thead><tbody>'
      + ranked.map((r) => `<tr><td>${r.rank ?? '-'}</td><td>${e(r.candidateName)}</td><td>${fmt(r.score)}</td><td>${BAND[r.band] || e(r.band)}</td></tr>`).join('')
      + '</tbody></table>';
  const cellFor = (r, c) => {
    const result = (r.criteria || []).find((x) => x.id === c.id);
    if (!result) return '-';
    if (c.kind === 'Essential') return { Met: 'Met', NotMet: 'Not met', Partly: 'Partly', Disputed: 'Disputed' }[result.outcome] || e(result.outcome);
    return result.average == null ? '-' : fmt(result.average);
  };
  const criteriaMatrix = `<table><thead><tr><th>Applicant</th>${criteria.map((c, i) => `<th>C${i + 1}</th>`).join('')}</tr></thead><tbody>`
    + ranked.map((r) => `<tr><td>${e(r.candidateName)}</td>${criteria.map((c) => `<td>${cellFor(r, c)}</td>`).join('')}</tr>`).join('')
    + `</tbody></table><p>C1, C2 ... are the criteria in section 3. Essential criteria: the committee's finding. Desirable criteria: the members' average rating (0-5).</p>`;

  const conflicts = ranked.reduce((n, r) => n + (r.raters || []).filter((x) => x.conflict).length, 0);
  const analysis = [`<p>${passedRows.length} of the ${ranked.length} applicant(s) assessed ${v2 ? `scored ${committee.PASS_MARK} points or more` : 'qualified'}; ${ranked.length - passedRows.length} did not.</p>`];
  if (v2 && passedRows[0]) {
    analysis.push(`<p>The highest total was ${fmt(passedRows[0].score)} points (${e(passedRows[0].candidateName)})`
      + `${passedRows.length > 1 ? `, and the lowest pass ${fmt(passedRows[passedRows.length - 1].score)} points (${e(passedRows[passedRows.length - 1].candidateName)})` : ''}.</p>`);
  }
  if (conflicts) analysis.push(`<p>Members declared a conflict of interest ${conflicts} time(s); they did not rate those applicants.</p>`);

  const decisions = exercise.decisions || [];
  const notes = [
    ...(changes || []).map((h) => `${e(h.memberName)} changed their rating of ${e(nameOf.get(h.assignment.applicationId) || 'an applicant')} on "${e(criterionLabel.get(h.criterionId) || h.criterionId)}" `
      + `from ${h.fromValue === 2 ? 'Met' : 'Not met'} to ${h.toValue === 2 ? 'Met' : 'Not met'}: ${e(h.reason)}`),
    // Rulings withdrawn at the joint review (16 Dec 2026) stay on the record.
    ...(Array.isArray(exercise.withdrawnRulings) ? exercise.withdrawnRulings : []).map((w) => `${e(w.by)} ruled "${e(criterionLabel.get(w.criterionId) || w.criterionId)}" `
      + `${w.outcome === 'Met' ? 'met' : 'not met'} for ${e(nameOf.get(w.applicationId) || 'an applicant')} (${e(w.reason)}); ${e(w.withdrawnBy)} withdrew that ruling: ${e(w.withdrawnReason)}`),
    ...decisions.map((d) => `The chair (${e(d.decidedByName)}) ruled "${e(criterionLabel.get(d.criterionId) || d.criterionId)}" ${d.outcome === 'Met' ? 'met' : 'not met'} for `
      + `${e(nameOf.get(d.applicationId) || 'an applicant')}: ${e(d.reason)}`)
  ];
  const reviewNotes = notes.length ? `<ul>${notes.map((t) => `<li>${t}</li>`).join('')}</ul>` : '<p>The members agreed on every essential criterion; nothing needed the joint review.</p>';

  // The proposed interview shortlist (15 Dec 2026): everyone the committee
  // passed, in its order - as sent to the DHRA once it has been.
  const proposedList = shortlisted.length
    ? shortlisted.map((a) => ({ name: a.candidate.fullName, rank: a.committeeRank }))
    : passedRows.map((r) => ({ name: r.candidateName, rank: r.rank }));
  const recs = proposedList.length
    ? [`That the following ${proposedList.length} applicant(s) who passed, in the committee's order, be invited for interview (the proposed interview shortlist, for EXCO's decision): `
      + `${proposedList.map((a) => `${e(a.name)} (rank ${a.rank})`).join(', ')}.`]
    : [`That the position of ${e(vacancy.title)} be re-advertised, as no applicant passed.`];
  const recommendations = `<ol>${recs.map((t) => `<li>${t}</li>`).join('')}</ol>`;
  // Every member signs (17 Dec 2026), on their link, once the exercise closes.
  // A member who handed over signs only when their ratings counted.
  const signers = members.filter((m) => !m.replacedAt || m.submittedAt).map((m) => ({ key: `committee:${m.id}`, name: m.name, role: roleOf(m) }));
  const signatureTable = signing.signatureTable(signers);

  return {
    ...(await templates.render('shortlistingReport', {
      date: longDate(new Date()), jobTitle: vacancy.title, jobRef: vacancy.jobRef, department: vacancy.department?.name,
      directorate: vacancy.department?.directorate?.name || 'UCAA', postingType: vacancy.postingType === 'Internal' ? 'internally' : 'externally',
      closingDate: longDate(vacancy.deadline), positionsRequired: vacancy.positionsRequired,
      received, assessed: ranked.length, passed: passedRows.length,
      committeeApproved: exercise.nominationDecidedAt ? `on ${longDate(exercise.nominationDecidedAt)}` : '',
      ratingDates: exercise.ratingOpenedAt ? `from ${dateRange([exercise.ratingOpenedAt, exercise.closedAt])}` : '',
      passMark: committee.PASS_MARK, essentialShare: committee.ESSENTIAL_SHARE, desirableShare: committee.DESIRABLE_SHARE,
      committeeTable, criteriaTable, resultsTable, criteriaMatrix, analysis: analysis.join(''), reviewNotes, recommendations, signatureTable
    }, `Shortlisting report - ${vacancy.jobRef}`)),
    vacancyId, applicationId: null, candidateIds: [], signers
  };
}

// A cut-off stage's results report (15 Dec 2026): each candidate's mark (or
// fit / unfit) and outcome by the stage's rule, for EXCO to decide who goes on.
async function stageReport(stageId) {
  const stage = await prisma.selectionStage.findUnique({
    where: { id: Number(stageId) },
    include: {
      results: { include: { application: { select: { candidateId: true, candidate: { select: { fullName: true } } } } } },
      assessors: { orderBy: { id: 'asc' } },
      marks: { where: { submittedAt: { not: null } }, select: { assessorId: true } }
    }
  });
  if (!stage) throw new AppError('Stage not found', 404);
  if (!['Closed', 'Decided'].includes(stage.status)) throw new AppError('The report is ready once the stage has closed', 422);
  const vacancy = await prisma.vacancy.findUnique({ where: { id: stage.vacancyId }, include: { department: true } });
  const next = await prisma.selectionStage.findFirst({ where: { vacancyId: stage.vacancyId, position: { gt: stage.position } }, orderBy: { position: 'asc' } });
  const { ranks } = stageRules.outcomes(stage, stage.results);
  const fitUnfit = stage.kind === 'FitUnfit';
  const rows = [...stage.results].sort((a, b) => (ranks.get(a.applicationId) ?? 999) - (ranks.get(b.applicationId) ?? 999) || a.application.candidate.fullName.localeCompare(b.application.candidate.fullName));
  const name = (r) => r.application.candidate.fullName;
  const shown = (r) => (r.absent ? 'Absent' : fitUnfit ? (r.fit ? 'Fit' : 'Unfit') : fmt(r.mark));
  const resultsTable = `<table><thead><tr>${fitUnfit ? '' : '<th>Rank</th>'}<th>Candidate</th><th>${fitUnfit ? 'Finding' : 'Mark (of 100)'}</th><th>Result</th></tr></thead><tbody>`
    + rows.map((r) => `<tr>${fitUnfit ? '' : `<td>${ranks.get(r.applicationId) ?? '-'}</td>`}<td>${e(name(r))}</td><td>${shown(r)}</td><td>${r.outcome === 'Pass' ? 'Passed' : 'Not successful'}</td></tr>`).join('')
    + '</tbody></table>';
  const passed = rows.filter((r) => r.outcome === 'Pass');
  const onward = next ? `the ${e(next.name)}` : 'the oral interview';
  const items = passed.length
    ? [`That ${passed.map((r) => `<strong>${e(name(r))}</strong>`).join(', ')} go on to ${onward}.`,
      ...(rows.length > passed.length ? [`That the other ${rows.length - passed.length} candidate(s) do not go further in this recruitment.`] : [])]
    : [`That no candidate goes on to ${onward}, as none passed the ${e(stage.name)}; the position of ${e(vacancy.title)} be re-advertised.`];
  const attended = rows.filter((r) => !r.absent).length;
  // A stage recorded by assessors is signed by each of them (17 Dec 2026);
  // one recorded by HR rests on the signed result sheets.
  // An assessor who handed over signs for what they submitted (17 Dec 2026).
  const marked = new Set((stage.marks || []).map((m) => m.assessorId));
  const stageNote = seatNotes(stage.assessors || []);
  const signers = stage.recordedBy === 'Panel'
    ? (stage.assessors || []).filter((a) => !a.replacedAt || marked.has(a.id)).map((a) => ({ key: `stage:${a.id}`, name: a.name, role: `Assessor${stageNote(a)}` }))
    : [];
  const signatureTable = signers.length ? `<p><strong>Signatures of the assessors</strong></p>${signing.signatureTable(signers)}` : '';
  return {
    ...(await templates.render('stageReport', {
      date: longDate(new Date()), jobTitle: vacancy.title, jobRef: vacancy.jobRef, department: vacancy.department?.name,
      stageName: stage.name, stageDate: stage.scheduledAt ? longDate(stage.scheduledAt) : 'the date set', venue: stage.venue || 'UCAA',
      recordedBy: stage.recordedBy === 'Panel' ? 'a panel of assessors (the average of their marks)' : 'HR, from the signed result sheet',
      rule: stageRules.ruleText(stage), invited: rows.length, attended, passed: passed.length, nextStep: onward,
      resultsTable, recommendations: `<ol>${items.map((t) => `<li>${t}</li>`).join('')}</ol>`, signatureTable
    }, `${stage.name} report - ${vacancy.jobRef}`)),
    vacancyId: stage.vacancyId, applicationId: null, candidateIds: rows.map((r) => r.application.candidateId), signers
  };
}

// Made-up values for previewing a template while it's being edited.
const SAMPLE = {
  date: longDate(new Date()), candidateName: 'Jane Achieng', candidateAddress: 'Entebbe, Uganda', jobTitle: 'Air Traffic Control Officer',
  jobRef: 'UCAA/ADV/EXT/001/2026', department: 'Air Traffic Management', signatoryTitle: SIGNATORY,
  salary: 'UGX 4,500,000 per month', allowances: 'Transport allowance UGX 300,000 per month', employmentType: 'permanent and pensionable',
  contractTerm: '', startDate: longDate(Date.now() + 30 * 86400000), dutyStation: 'Entebbe International Airport',
  responseDeadline: longDate(Date.now() + 14 * 86400000), acceptedDate: longDate(new Date()),
  conditionsList: list(['Satisfactory reference checks', 'A certificate of medical fitness']),
  interviewDate: longDate(Date.now() + 7 * 86400000), interviewTime: '10:00', venue: 'Board Room, UCAA Head Office',
  instructions: 'Please bring your National ID and the originals of your certificates.', positionsRequired: 2, salaryScale: 'U5',
  shortlistTable: '<table><thead><tr><th>#</th><th>Candidate</th></tr></thead><tbody><tr><td>1</td><td>Jane Achieng</td></tr></tbody></table>',
  directorate: 'Air Navigation Services', postingType: 'externally', closingDate: longDate(Date.now() - 30 * 86400000),
  shortlistingDates: 'from 2 to 5 December 2026', excoShortlistApproval: 'on 9 December 2026 (EXCO 45/2026)', interviewDates: '15 December 2026',
  venue: 'Board Room, UCAA Head Office', invited: 8, attended: 8, attendanceRate: 100, oralWeight: 60, competencyWeight: 40, finalScoreParts: 'the oral interview (60%), the psychometric test (20%) and the practical test (20%)', passMark: 70,
  panelTable: '<table><thead><tr><th>#</th><th>Name</th><th>Title</th><th>Role</th></tr></thead><tbody><tr><td>1</td><td>John Okello</td><td>Director ANS</td><td>Chairperson</td></tr></tbody></table>',
  criteriaTable: '<table><thead><tr><th>#</th><th>Criterion</th><th>Marks</th></tr></thead><tbody><tr><td>1</td><td>Technical knowledge</td><td>30</td></tr></tbody></table>',
  scoresTable: '<table><thead><tr><th>Rank</th><th>Candidate</th><th>Final score</th></tr></thead><tbody><tr><td>1</td><td>Jane Achieng</td><td>81.5</td></tr></tbody></table>',
  analysis: '<p>5 of the 8 candidates interviewed scored 70% or more.</p>', reviewNotes: '',
  recommendations: '<ol><li>That <strong>Jane Achieng</strong> (81.5%) be appointed to the position of Air Traffic Control Officer.</li></ol>',
  signatureTable: '<table><thead><tr><th>Name</th><th>Role</th><th>Signature</th><th>Date</th></tr></thead><tbody><tr><td>John Okello</td><td>Chairperson</td><td></td><td></td></tr></tbody></table>',
  received: 64, assessed: 58, passed: 12, committeeApproved: 'on 1 December 2026', ratingDates: 'from 2 to 5 December 2026', essentialShare: 70, desirableShare: 30,
  committeeTable: '<table><thead><tr><th>#</th><th>Name</th><th>Role</th></tr></thead><tbody><tr><td>1</td><td>John Okello</td><td>Chairperson</td></tr></tbody></table>',
  resultsTable: '<table><thead><tr><th>Rank</th><th>Applicant</th><th>Essential (of 70)</th><th>Desirable (of 30)</th><th>Total</th><th>Result</th></tr></thead><tbody><tr><td>1</td><td>Jane Achieng</td><td>70</td><td>24</td><td>94</td><td>Passed</td></tr></tbody></table>',
  criteriaMatrix: '<table><thead><tr><th>Applicant</th><th>C1</th></tr></thead><tbody><tr><td>Jane Achieng</td><td>Met</td></tr></tbody></table>',
  stageName: 'Written test', stageDate: '12 December 2026', recordedBy: 'HR, from the signed result sheet', rule: 'Pass mark 60 out of 100', nextStep: 'the oral interview'
};

function preview(key, body) {
  return { title: templates.DEFAULTS[key]?.name, html: templates.onLetterhead(key, templates.fill(key, body, SAMPLE), SAMPLE), unknown: templates.unknownPlaceholders(key, body) };
}

module.exports = { offerLetter, appointmentInstrument, interviewInvitation, regretLetter, excoShortlist, interviewReport, shortlistingReport, stageReport, preview };
