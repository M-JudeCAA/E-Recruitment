// The applications part of HR's morning email (UAT, 3 Dec 2026: no email
// per application any more - one summary a working day instead). Sent by
// scripts/sendApprovalReminders.js with the approvals reminder, as one email.
//
// The window is whole days in APP_TIMEZONE, from the start of the previous
// working day to the start of today - so Monday's covers Friday to Sunday,
// and an application submitted before the email goes out comes tomorrow.
// Nothing about the applicants themselves, only counts per vacancy.
const prisma = require('../config/db');
const { escapeHtml, localDay, dayBounds, formatDay, formatDeadline } = require('../utils/interviewFormat');
const { absoluteLink } = require('./notificationService');

const NOT_SUBMITTED = ['Draft'];

function previousWorkingDay(day) {
  const [y, m, d] = day.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  const back = date.getUTCDay() === 1 ? 3 : date.getUTCDay() === 0 ? 2 : 1;
  date.setUTCDate(date.getUTCDate() - back);
  return date.toISOString().slice(0, 10);
}

function summaryWindow(now) {
  const today = localDay(now);
  return { from: dayBounds(previousWorkingDay(today)).start, to: dayBounds(today).start };
}

// [{ vacancyId, jobRef, title, newCount, total, deadline, status }] for every
// vacancy with an application submitted in the window, most new first.
async function newApplications(now) {
  const { from, to } = summaryWindow(now);
  const fresh = (await prisma.application.findMany({
    where: { submittedDate: { gte: from, lt: to }, status: { notIn: NOT_SUBMITTED } },
    select: { vacancyId: true }
  })) || [];
  if (!fresh.length) return { from, to, vacancies: [] };
  const ids = [...new Set(fresh.map((a) => a.vacancyId))];
  const [vacancies, all] = await Promise.all([
    prisma.vacancy.findMany({ where: { id: { in: ids } }, select: { id: true, jobRef: true, title: true, deadline: true, status: true } }),
    prisma.application.findMany({ where: { vacancyId: { in: ids }, status: { notIn: NOT_SUBMITTED } }, select: { vacancyId: true } })
  ]);
  const count = (rows, id) => (rows || []).filter((r) => r.vacancyId === id).length;
  const rows = (vacancies || []).map((v) => ({
    vacancyId: v.id, jobRef: v.jobRef, title: v.title, deadline: v.deadline, status: v.status,
    newCount: count(fresh, v.id), total: count(all, v.id)
  }));
  rows.sort((a, b) => b.newCount - a.newCount || a.vacancyId - b.vacancyId);
  return { from, to, vacancies: rows };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function totalNew(vacancies) {
  return vacancies.reduce((s, v) => s + v.newCount, 0);
}

// Since when, in words: "yesterday" or "since Friday 4 December".
function sinceText(from, now) {
  const [y, m, d] = localDay(now).split('-').map(Number);
  const yesterday = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
  return localDay(from) === yesterday ? 'yesterday' : `since ${formatDay(localDay(from))}`;
}

function deadlineText(v, now) {
  if (!v.deadline) return '';
  return new Date(v.deadline) > now ? `closes ${formatDeadline(v.deadline)}` : 'applications closed';
}

// The email section: a heading line and one row per vacancy.
function html(summary, now) {
  const rows = summary.vacancies.map((v) => {
    const url = absoluteLink(`/hr/vacancy/${v.vacancyId}?tab=applicants`);
    const name = escapeHtml(`${v.jobRef} ${v.title}`);
    return `<tr>
<td style="padding:6px 8px;border-bottom:1px solid #e5e7eb">${url ? `<a href="${escapeHtml(url)}">${name}</a>` : name}</td>
<td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:right;font-weight:600">${v.newCount}</td>
<td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:right">${v.total}</td>
<td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;color:#6b7280">${escapeHtml(deadlineText(v, now))}</td>
</tr>`;
  }).join('');
  return `<p>${escapeHtml(`${plural(totalNew(summary.vacancies), 'new application')} ${sinceText(summary.from, now)}:`)}</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;font-size:14px">
<tr><th align="left" style="padding:6px 8px;border-bottom:2px solid #d1d5db">Vacancy</th><th align="right" style="padding:6px 8px;border-bottom:2px solid #d1d5db">New</th><th align="right" style="padding:6px 8px;border-bottom:2px solid #d1d5db">Total</th><th align="left" style="padding:6px 8px;border-bottom:2px solid #d1d5db">Deadline</th></tr>
${rows}
</table>`;
}

module.exports = { newApplications, summaryWindow, previousWorkingDay, totalNew, sinceText, html, plural };
