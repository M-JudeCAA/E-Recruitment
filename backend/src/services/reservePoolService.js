const settings = require('./settingsService');

// The reserve pool's retention (UAT, 8 Dec 2026; UCAA's interview report:
// runners-up are "placed on the talent pool for six months"). A Reserve on
// an approved merit list can be moved up to Primary - and so be offered the
// job - only until reservePoolMonths (a setting, default 6) after the list
// was approved (Application.meritApprovedAt). After that the reserve list
// has lapsed: nobody is promoted from it (workflowService.promoteNextReserve),
// and scripts/expireReservePool.js closes each remaining reserve's
// application and tells them.

const MONTH_KEY = 'reservePoolMonths';

const months = () => settings.get(MONTH_KEY);

// Calendar months, as people count them: approved 31 Jan + 1 month is 28/29 Feb.
function addMonths(date, n) {
  const d = new Date(date);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}

/** When a reserve list approved at approvedAt lapses. */
const expiresAt = (approvedAt, n) => (approvedAt ? addMonths(approvedAt, n) : null);

/** Lists approved after this are still open (now less the retention period). */
const cutoff = (n, now = new Date()) => addMonths(now, -n);

module.exports = { MONTH_KEY, months, addMonths, expiresAt, cutoff };
