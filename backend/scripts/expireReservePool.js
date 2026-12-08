// Run on a schedule (the scheduler worker, or cron), not as an in-process
// timer inside the API - same reasoning as scripts/checkSlaEscalations.js.
// 0 * * * * cd /path/to/backend && node scripts/expireReservePool.js
//
// The reserve list lapses reservePoolMonths (a setting, default 6) after the
// merit list was approved (services/reservePoolService.js). Each reserve
// still waiting then - on the approved list as Reserve, Interviewed, no
// offer - has their application closed, and is told only that the vacancy
// has closed (the reason is kept for HR in the audit trail). Their place on the merit list is cleared, as for any
// rejection; a Principal HR Officer can reinstate the application
// (applicationReinstatementService) if it was wrong. The Principal HR
// Officers are told, once per vacancy.
require('dotenv').config();
const prisma = require('../src/config/db');
const reservePool = require('../src/services/reservePoolService');
const auditService = require('../src/services/auditService');
const { CLEARED_MERIT } = require('../src/services/meritListService');
const { notifyCandidate } = require('../src/services/candidateNotificationService');
const { notify } = require('../src/services/notificationService');
const conflictOfInterest = require('../src/services/conflictOfInterestService');

// What the candidate sees (My applications shows the rejection reason): no
// reason beyond the vacancy closing. The full reason is kept for HR in the audit trail.
const CANDIDATE_REASON = 'The vacancy has closed.';
const REASON = (months) => `The reserve list for this vacancy has closed (${months} month${months === 1 ? '' : 's'} after the merit list was approved).`;

const LAPSED = (cutoff) => ({
  meritStatus: 'Approved', meritListStatus: 'Reserve', status: 'Interviewed', offer: null, meritApprovedAt: { lte: cutoff }
});

async function run(now = new Date()) {
  const months = await reservePool.months();
  const cutoff = reservePool.cutoff(months, now);
  const lapsed = await prisma.application.findMany({
    where: LAPSED(cutoff),
    select: { id: true, candidateId: true, vacancyId: true, meritRank: true, meritApprovedAt: true, vacancy: { select: { title: true, jobRef: true } } }
  });
  const closed = [];
  for (const a of lapsed) {
    // Only if still a waiting reserve - promoted or offered meanwhile, it stays.
    const result = await prisma.application.updateMany({
      where: { id: a.id, ...LAPSED(cutoff) },
      data: {
        status: 'Rejected', rejectedAt: now, rejectedById: null, rejectionReason: CANDIDATE_REASON, statusBeforeRejection: 'Interviewed',
        rank: null, listStatus: null, ...CLEARED_MERIT, rankVersion: { increment: 1 }
      }
    });
    if (result.count === 0) continue;
    closed.push(a);
    await auditService.record({
      entityType: 'Application', entityId: a.id, action: 'Application rejected (reserve list lapsed)', actor: { performedById: null },
      before: { status: 'Interviewed', meritListStatus: 'Reserve', meritRank: a.meritRank }, after: { status: 'Rejected' },
      fields: ['status'], comment: REASON(months), details: { meritApprovedAt: a.meritApprovedAt, reservePoolMonths: months }
    });
    await notifyCandidate(a.candidateId, 'ApplicationRejected',
      // Thanks, and that the vacancy has closed - never why (decided 8 Dec 2026).
      `Thank you for your interest in the position of ${a.vacancy.title} at UCAA, and for the time and effort you gave to our selection process. `
      + 'The vacancy has now closed. We encourage you to apply for future vacancies that match your skills and experience.')
      .catch((err) => console.error(`Reserve list notice to candidate ${a.candidateId} failed:`, err.message));
  }
  const byVacancy = new Map();
  for (const a of closed) byVacancy.set(a.vacancyId, [...(byVacancy.get(a.vacancyId) || []), a]);
  for (const [vacancyId, apps] of byVacancy) {
    const v = apps[0].vacancy;
    // Not to a Principal HR Officer who applied for the vacancy.
    const applied = new Set(await conflictOfInterest.staffIdsAppliedFor(vacancyId).catch(() => []));
    const phros = await prisma.staffUser.findMany({ where: { role: 'Principal_HR_Officer', active: true }, select: { id: true } });
    for (const { id } of phros.filter((x) => !applied.has(x.id))) {
      await notify(id, 'ReserveListLapsed', vacancyId,
        `The reserve list for ${v.jobRef} ${v.title} has closed (${months} months after the merit list was approved). `
        + `${apps.length} reserve${apps.length === 1 ? '' : 's'} told their application has ended.`, { email: false })
        .catch((err) => console.error(`Reserve list notice to staff ${id} failed:`, err.message));
    }
  }
  return `Reserve lists checked (${months} months). ${closed.length} reserve(s) on ${byVacancy.size} vacancy list(s) closed.`;
}

module.exports = { run, REASON, CANDIDATE_REASON };

if (require.main === module) {
  require('../src/utils/jobRunner').runAsScript('expireReservePool', run);
}
