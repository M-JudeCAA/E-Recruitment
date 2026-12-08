const prisma = require('../config/db');
const templates = require('./templateService');
const { describeSalary } = require('./offerService');
const { escapeHtml } = require('../utils/interviewFormat');
const { computeExperienceYears, highestEducationLevel } = require('./screeningService');
const { AppError } = require('../utils/errorResponse');
const panelRules = require('./interviewPanelService');
const reservePool = require('./reservePoolService');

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

// The oral interview report, from the closed interview panel's scores
// (interviewPanelController). Each panelist's total is shown beside the
// oral, competency and final scores, ranked; the recommendations follow
// the ranking: the top passes up to the number of positions are recommended
// for appointment, the other passes for the talent pool.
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
      include: { panelScores: true, application: { select: { candidateId: true, candidate: { select: { fullName: true } } } } },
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
  const roleOf = (p) => (p.isChair ? 'Chairperson' : p.isSecretary ? 'Secretary' : 'Member');

  const panelTable = '<table><thead><tr><th>#</th><th>Name</th><th>Title</th><th>Role</th></tr></thead><tbody>'
    + panel.panelists.map((p, i) => `<tr><td>${i + 1}</td><td>${e(p.name)}</td><td>${e(p.title || '')}</td><td>${roleOf(p)}</td></tr>`).join('')
    + '</tbody></table>';
  const criteria = Array.isArray(panel.criteria) ? panel.criteria : [];
  const criteriaTable = '<table><thead><tr><th>#</th><th>Criterion</th><th>Marks</th></tr></thead><tbody>'
    + criteria.map((c, i) => `<tr><td>${i + 1}</td><td>${e(c.label)}</td><td>${c.maxMarks}</td></tr>`).join('')
    + `<tr><td></td><td><strong>Total</strong></td><td><strong>${panelRules.TOTAL_MARKS}</strong></td></tr></tbody></table>`;
  const withCompetency = panel.competencyWeight > 0;
  const head = ['Rank', 'Candidate', ...panel.panelists.map((p) => e(p.name)), 'Oral (average)', ...(withCompetency ? ['Competency'] : []), 'Final score', 'Remark'];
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
      return `<tr><td>${rankOf.get(r.id) ?? '-'}</td><td>${e(name(r))}</td>${panel.panelists.map((p) => `<td>${totalBy(r, p)}</td>`).join('')}`
        + `<td>${fmt(r.oralScore)}</td>${withCompetency ? `<td>${fmt(r.competencyScore)}</td>` : ''}<td><strong>${fmt(r.score)}</strong></td><td>${remark}</td></tr>`;
    }).join('')
    + '</tbody></table>';

  const analysis = [];
  analysis.push(`<p>${passed.length} of the ${held.length} candidate(s) interviewed scored ${panelRules.PASS_MARK}% or more.</p>`);
  if (ranked[0]) {
    const gap = ranked[1] ? ` - ${fmt(ranked[0].score - ranked[1].score)} marks ahead of ${e(name(ranked[1]))} with ${fmt(ranked[1].score)}%` : '';
    analysis.push(`<p>${e(name(ranked[0]))} had the highest final score, ${fmt(ranked[0].score)}%${gap}.</p>`);
  }
  const reviewed = held.filter((r) => r.panelReviewedAt);
  const reviewNotes = reviewed.length
    ? `<p>The panelists' scores for the following candidate(s) were more than ${panelRules.REVIEW_GAP} marks apart; the panel discussed them and the chair confirmed the result:</p><ul>`
      + reviewed.map((r) => `<li>${e(name(r))}: ${e(r.panelReviewNote)} (${e(r.panelReviewedBy)})</li>`).join('') + '</ul>'
    : '';
  const items = [];
  if (appoint.length) items.push(`That ${appoint.map((r) => `<strong>${e(name(r))}</strong> (${fmt(r.score)}%)`).join(', ')} be appointed to the position of ${e(vacancy.title)}.`);
  else items.push(`That the position of ${e(vacancy.title)} be re-advertised, as no candidate reached the pass mark of ${panelRules.PASS_MARK}%.`);
  const months = await reservePool.months();
  if (pool.length) items.push(`That ${pool.map((r) => `${e(name(r))} (${fmt(r.score)}%)`).join(', ')}, who also passed, be placed on the Directorate talent pool (the reserve list) for ${months} month${months === 1 ? '' : 's'} from the approval of the merit list, in the order of merit above.`);
  const recommendations = `<ol>${items.map((t) => `<li>${t}</li>`).join('')}</ol>`;
  const signatureTable = '<table><thead><tr><th>Name</th><th>Role</th><th>Signature</th><th>Date</th></tr></thead><tbody>'
    + panel.panelists.map((p) => `<tr><td>${e(p.name)}</td><td>${roleOf(p)}</td><td>&nbsp;<br><br></td><td>&nbsp;</td></tr>`).join('')
    + '</tbody></table>';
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
      oralWeight: 100 - panel.competencyWeight, competencyWeight: panel.competencyWeight, passMark: panelRules.PASS_MARK,
      panelTable, criteriaTable, scoresTable, analysis: analysis.join(''), reviewNotes, recommendations, signatureTable
    }, `Oral interview report - ${vacancy.jobRef}`)),
    vacancyId, applicationId: null, candidateIds: rounds.map((r) => r.application.candidateId)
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
  venue: 'Board Room, UCAA Head Office', invited: 8, attended: 8, attendanceRate: 100, oralWeight: 70, competencyWeight: 30, passMark: 70,
  panelTable: '<table><thead><tr><th>#</th><th>Name</th><th>Title</th><th>Role</th></tr></thead><tbody><tr><td>1</td><td>John Okello</td><td>Director ANS</td><td>Chairperson</td></tr></tbody></table>',
  criteriaTable: '<table><thead><tr><th>#</th><th>Criterion</th><th>Marks</th></tr></thead><tbody><tr><td>1</td><td>Technical knowledge</td><td>30</td></tr></tbody></table>',
  scoresTable: '<table><thead><tr><th>Rank</th><th>Candidate</th><th>Final score</th></tr></thead><tbody><tr><td>1</td><td>Jane Achieng</td><td>81.5</td></tr></tbody></table>',
  analysis: '<p>5 of the 8 candidates interviewed scored 70% or more.</p>', reviewNotes: '',
  recommendations: '<ol><li>That <strong>Jane Achieng</strong> (81.5%) be appointed to the position of Air Traffic Control Officer.</li></ol>',
  signatureTable: '<table><thead><tr><th>Name</th><th>Role</th><th>Signature</th><th>Date</th></tr></thead><tbody><tr><td>John Okello</td><td>Chairperson</td><td></td><td></td></tr></tbody></table>'
};

function preview(key, body) {
  return { title: templates.DEFAULTS[key]?.name, html: templates.onLetterhead(key, templates.fill(key, body, SAMPLE), SAMPLE), unknown: templates.unknownPlaceholders(key, body) };
}

module.exports = { offerLetter, appointmentInstrument, interviewInvitation, regretLetter, excoShortlist, interviewReport, preview };
