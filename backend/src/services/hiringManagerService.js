const prisma = require('../config/db');
const { sendMail } = require('../utils/mailer');
const { escapeHtml, formatDeadline } = require('../utils/interviewFormat');
const { internalDomains } = require('./entraAuthService');
const { applicantAmong } = require('./conflictOfInterestService');
const { formatAs } = require('../utils/textCase');

// The hiring manager: the UCAA employee the vacancy is being filled for,
// picked from the directory when the vacancy is created (or later). They
// have no access to the system - they are kept informed by email as the
// vacancy moves from stage to stage (advertised, applications closed, review,
// committee shortlisting, EXCO approval, interviews, merit list, offers,
// hire), and nothing else: never about a single application as it arrives.
// notify() never throws: a failed email must not fail the action that
// triggered it.

const MAX = 191;

/**
 * Reads { name, email, entraObjectId?, jobTitle? } from a request body.
 * null/'' clears it. Returns { data } (Vacancy columns) or { error }.
 */
function parseHiringManager(input) {
  if (input === null || input === '') {
    return { data: { hiringManagerName: null, hiringManagerEmail: null, hiringManagerEntraId: null, hiringManagerJobTitle: null } };
  }
  if (typeof input !== 'object' || Array.isArray(input)) return { error: 'hiringManager must be an object' };
  const name = formatAs('name', String(input.name || '')).slice(0, MAX);
  const email = String(input.email || '').trim().toLowerCase().slice(0, MAX);
  if (name.length < 2) return { error: 'Enter the hiring manager\'s name' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'Enter the hiring manager\'s email' };
  if (!internalDomains().includes(email.split('@')[1])) {
    return { error: 'The hiring manager must be a UCAA employee - use their UCAA email address' };
  }
  const entraId = input.entraObjectId ? String(input.entraObjectId).trim() : '';
  return {
    data: {
      hiringManagerName: name,
      hiringManagerEmail: email,
      hiringManagerEntraId: /^[0-9a-f-]{36}$/i.test(entraId) ? entraId.toLowerCase() : null,
      hiringManagerJobTitle: input.jobTitle ? String(input.jobTitle).trim().slice(0, MAX) || null : null
    }
  };
}

const list = (names) => `<ul>${names.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul>`;
const day = (d) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: process.env.APP_TIMEZONE || 'Africa/Kampala' });

// Subject and body (HTML, escaped) per milestone.
const MESSAGES = {
  published: (v) => ({
    subject: 'advertised',
    body: `<p>The vacancy has been approved and is now advertised.${v.deadline ? ` Applications close on <strong>${formatDeadline(v.deadline)}</strong>.` : ''}</p>`
  }),
  applicationsClosed: (v, d) => ({
    subject: 'applications closed',
    body: `<p>Applications have closed: <strong>${d.count}</strong> application${d.count === 1 ? ' was' : 's were'} received. HR will now review them.</p>`
  }),
  reviewStarted: () => ({
    subject: 'review started',
    body: '<p>HR has started reviewing the applications against the requirements of the job.</p>'
  }),
  shortlistingStarted: (v, d) => ({
    subject: 'shortlisting started',
    body: `<p>The shortlisting committee has started assessing the ${d.count} applicant${d.count === 1 ? '' : 's'} who met the requirements.</p>`
  }),
  shortlistingComplete: () => ({
    subject: 'shortlisting complete',
    body: '<p>The shortlisting committee has finished its assessment. HR will propose the interview shortlist, which then goes to EXCO for approval.</p>'
  }),
  shortlistApproved: (v, d) => ({
    subject: 'interview shortlist approved',
    body: `<p>EXCO has approved the interview shortlist: <strong>${d.names.length}</strong> candidate${d.names.length === 1 ? '' : 's'}.</p>${list(d.names)}<p>HR will schedule the interviews next.</p>`
  }),
  interviewsScheduled: (v, d) => ({
    subject: 'interviews scheduled',
    body: `<p>${d.count} interview${d.count === 1 ? ' has' : 's have'} been scheduled${d.from ? `, from <strong>${day(d.from)}</strong>${d.to && day(d.to) !== day(d.from) ? ` to <strong>${day(d.to)}</strong>` : ''}` : ''}.</p>`
  }),
  meritListApproved: (v, d) => ({
    subject: 'merit list approved',
    body: `<p>The merit list has been approved. Recommended for appointment:</p>${list(d.primary)}${d.reserve.length ? `<p>In reserve:</p>${list(d.reserve)}` : ''}<p>HR will now prepare the offer${d.primary.length === 1 ? '' : 's'}.</p>`
  }),
  offerMade: (v, d) => ({
    subject: 'offer made',
    body: `<p>An offer of appointment has been made to <strong>${escapeHtml(d.candidateName || 'the recommended candidate')}</strong>. HR will let you know when they answer.</p>`
  }),
  offerAccepted: (v, d) => ({
    subject: d.filled ? 'filled' : 'offer accepted',
    body: `<p><strong>${escapeHtml(d.candidateName)}</strong> has accepted the offer${d.startDate ? `, starting on ${day(d.startDate)}` : ''}.</p>${d.filled ? '<p>All positions on this vacancy are now filled.</p>' : ''}`
  }),
  hired: (v, d) => ({
    subject: 'hired',
    body: `<p><strong>${escapeHtml(d.candidateName)}</strong> has been hired${d.startDate ? `, starting on ${day(d.startDate)}` : ''}. HR has opened onboarding case ${escapeHtml(d.caseRef)}.</p>`
  }),
  hireCancelled: (v, d) => ({
    subject: 'hire cancelled',
    body: `<p>HR has cancelled the hire of <strong>${escapeHtml(d.candidateName || 'the candidate')}</strong> (onboarding case ${escapeHtml(d.caseRef)}). HR will let you know what happens next with this post.</p>`
  }),
  recruitmentEnded: (v, d) => ({
    subject: 'recruitment ended',
    body: `<p>The vacancy has been closed and the recruitment ended${d.reason ? `: ${escapeHtml(d.reason)}` : '.'}</p><p>The applicants still being considered have been told it will not go further.</p>`
  }),
  offerNotTaken: (v, d) => ({
    subject: 'offer not taken up',
    body: `<p>The offer to <strong>${escapeHtml(d.candidateName)}</strong> was ${escapeHtml(d.outcome)}.${d.promotedName ? ` <strong>${escapeHtml(d.promotedName)}</strong>, next on the merit list, moves up.` : ''}</p>`
  }),
  excoDecision: (v, d) => ({
    subject: `EXCO ${d.outcome}`,
    body: `<p>EXCO's decision on the ${escapeHtml(d.report)}: <strong>${escapeHtml(d.outcome)}</strong>.${d.next ? ` ${escapeHtml(d.next)}` : ''}</p>`
  }),
  closed: (v, d) => ({
    subject: 'closed',
    body: `<p>The vacancy has been closed${d.reason ? `: ${escapeHtml(d.reason)}` : '.'}</p>`
  })
};

async function notify(vacancyOrId, event, details = {}) {
  try {
    const vacancy = typeof vacancyOrId === 'object' && vacancyOrId?.hiringManagerEmail !== undefined
      ? vacancyOrId
      : await prisma.vacancy.findUnique({ where: { id: Number(vacancyOrId?.id ?? vacancyOrId) } });
    if (!vacancy?.hiringManagerEmail || !MESSAGES[event]) return false;
    // A hiring manager who applied for the vacancy is a candidate on it:
    // they hear nothing about the other applicants.
    if (await applicantAmong(vacancy.id, [{ email: vacancy.hiringManagerEmail }])) return false;
    const { subject, body } = MESSAGES[event](vacancy, details);
    await sendMail({
      to: vacancy.hiringManagerEmail,
      subject: `Recruitment update: ${vacancy.title} (${vacancy.jobRef}) - ${subject}`,
      html: `<p>Dear ${escapeHtml(vacancy.hiringManagerName || 'colleague')},</p>`
        + `<p>An update on the recruitment for <strong>${escapeHtml(vacancy.title)}</strong> (${escapeHtml(vacancy.jobRef)}), for which you are the hiring manager.</p>`
        + body
        + '<p>You are receiving this because HR named you as the hiring manager. There is nothing you need to do in the system - contact HR with any questions.</p>'
        + '<p>UCAA Human Resources</p>'
    });
    return true;
  } catch (err) {
    console.error(`Hiring manager update (${event}) failed:`, err);
    return false;
  }
}

module.exports = { parseHiringManager, notify, MESSAGES };
