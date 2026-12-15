// Unsuccessful candidates are told once the job is closed (UAT, 14 Dec 2026).
//
// An application can be rejected at many points of a selection - the
// shortlisting committee did not pass it, EXCO struck it off the shortlist
// or the interview report, it fell below the interview pass mark, HR
// rejected it, a paper interview result said Reject. From now on the
// rejection is recorded as before (status, reason, audit trail) but the
// candidate is not told then: Application.regretHeldAt marks the thank-you
// as held, and My applications keeps showing where the application stood
// (candidateController.candidateStatus).
//
// The held thank-yous go out together when the job is closed:
//   - the vacancy is filled (the acceptance that fills it - offerController),
//   - the recruitment is ended or the vacancy closed with nothing left in
//     progress (vacancyClosureService / vacancyController.close),
//   - or a Principal HR Officer sends them (POST /api/vacancies/:id/held-regrets),
//     for a vacancy left closed with no one appointed.
// Reinstating an application drops its held thank-you (it was never sent).
//
// Each candidate gets the same thank-you as before (excoDecisionService.thankYou):
// their application was not successful - never why.
const prisma = require('../config/db');
const audit = require('./auditService');
const { notifyCandidate } = require('./candidateNotificationService');

const WHY = {
  filled: 'Regret sent (vacancy filled)',
  ended: 'Regret sent (recruitment ended)',
  closed: 'Regret sent (vacancy closed)',
  hr: 'Regret sent by HR'
};

/** Marks these applications' thank-yous as held. `db` may be a transaction. */
async function hold(applicationIds, db = prisma, now = new Date()) {
  const ids = [...new Set((applicationIds || []).filter(Boolean))];
  if (!ids.length) return 0;
  const { count } = await db.application.updateMany({ where: { id: { in: ids }, regretHeldAt: null }, data: { regretHeldAt: now } });
  return count;
}

/** How many thank-yous are held on a vacancy. */
function countHeld(vacancyId) {
  return prisma.application.count({ where: { vacancyId, status: 'Rejected', regretHeldAt: { not: null } } });
}

/**
 * Sends every held thank-you on the vacancy. `reason` 'filled' | 'ended' |
 * 'closed' | 'hr'; `actor` from audit.actorFrom (empty when nobody on the
 * staff side acted). Returns the number sent. Never throws.
 */
async function release(vacancy, reason, actor = {}) {
  try {
    // excoDecisionService requires vacancyClosureService, which requires this - read it when used.
    const { thankYou } = require('./excoDecisionService');
    const held = await prisma.application.findMany({
      where: { vacancyId: vacancy.id, status: 'Rejected', regretHeldAt: { not: null } },
      select: { id: true, candidateId: true, regretHeldAt: true }
    });
    const sent = [];
    for (const a of held) {
      // Once each: two closings at the same moment can't both send it.
      const { count } = await prisma.application.updateMany({ where: { id: a.id, regretHeldAt: { not: null } }, data: { regretHeldAt: null } });
      if (count === 1) sent.push(a);
    }
    await audit.recordMany(sent.map((a) => ({
      entityType: 'Application', entityId: a.id, action: WHY[reason] || WHY.hr, actor,
      details: { heldSince: a.regretHeldAt }
    })));
    for (const a of sent) {
      await notifyCandidate(a.candidateId, 'ApplicationRejected', thankYou(vacancy.title))
        .catch((err) => console.error(`Regret to candidate ${a.candidateId} failed:`, err.message));
    }
    return sent.length;
  } catch (err) {
    console.error(`Sending the held regrets of vacancy ${vacancy?.id} failed:`, err.message);
    return 0;
  }
}

/**
 * After a rejection whose thank-you was held: if the job is already closed -
 * the vacancy filled, or closed with nobody left in progress - it goes out
 * now rather than waiting for a closing that has already happened. Call it
 * once the rejection has committed. Never throws.
 */
async function releaseIfConcluded(vacancyId, actor = {}) {
  try {
    const vacancy = await prisma.vacancy.findUnique({ where: { id: vacancyId }, select: { id: true, title: true, status: true } });
    if (!vacancy) return 0;
    if (vacancy.status === 'Filled') return release(vacancy, 'filled', actor);
    if (vacancy.status !== 'Closed') return 0;
    const closure = require('./vacancyClosureService');
    if ((await closure.inProgress(vacancy.id)).any) return 0;
    return release(vacancy, 'closed', actor);
  } catch (err) {
    console.error(`Checking the held regrets of vacancy ${vacancyId} failed:`, err.message);
    return 0;
  }
}

module.exports = { hold, countHeld, release, releaseIfConcluded, WHY };
