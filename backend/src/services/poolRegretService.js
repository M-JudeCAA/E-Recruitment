// Applicants who will not be interviewed are told so, and thanked - never left
// "Being reviewed" once the selection has moved past them.
//
//  - When EXCO's decision on the interview shortlist is recorded (approved,
//    with or without changes), everyone the shortlisting committee did not
//    pass and who is still in the pool: they can't be interviewed anyway, and
//    they hear at the same time as those who are.
//  - When the vacancy is filled, everyone still in the pool (passed but not
//    proposed, or never given to a committee): until then HR could still draw
//    an additional shortlist from them.
//
// The candidate is told only that the application was not successful (as for
// every regret, excoDecisionService.thankYou); the reason is in the audit
// trail. A Principal HR Officer can reinstate anyone (applicationReinstatementService).
const prisma = require('../config/db');
const audit = require('./auditService');
const { notifyCandidate } = require('./candidateNotificationService');
const { CANDIDATE_REASON, thankYou } = require('./excoDecisionService');

const POOL_STATUSES = ['Submitted', 'UnderReview'];
// Scoring 2 calls it Failed, scoring 1 NotQualified.
const COMMITTEE_NOT_PASSED = ['Failed', 'NotQualified'];

const WHY = {
  committee: 'Application rejected (not passed by the shortlisting committee, EXCO approved the interview shortlist)',
  filled: 'Application rejected (not shortlisted, vacancy filled)'
};

function poolWhere(vacancyId, reason) {
  return {
    vacancyId,
    status: { in: POOL_STATUSES },
    ...(reason === 'committee' ? { committeeBand: { in: COMMITTEE_NOT_PASSED } } : {})
  };
}

/** How many would be thanked now - shown to HR before they record EXCO's decision. */
function countToThank(vacancyId, reason) {
  return prisma.application.count({ where: poolWhere(vacancyId, reason) });
}

/**
 * Rejects and thanks them. `reason` 'committee' | 'filled'; `actor` from
 * audit.actorFrom (null for a candidate's own acceptance - nobody on the staff
 * side made the decision). Returns the number thanked. Never throws.
 */
async function thankPool(vacancy, reason, actor = {}) {
  try {
    if (reason === 'filled') {
      // A committee still assessing hasn't finished with them.
      const exercise = await prisma.shortlistExercise.findFirst({ where: { vacancyId: vacancy.id }, select: { status: true } });
      if (exercise && exercise.status !== 'Closed') return 0;
    }
    const pool = await prisma.application.findMany({
      where: poolWhere(vacancy.id, reason), select: { id: true, status: true, candidateId: true }
    });
    const now = new Date();
    const thanked = [];
    for (const a of pool) {
      // Only if it still stands as read - a reviewer acting at the same moment wins.
      const { count } = await prisma.application.updateMany({
        where: { id: a.id, status: a.status },
        data: {
          status: 'Rejected', rejectedAt: now, rejectedById: actor.performedById ?? null,
          rejectionReason: CANDIDATE_REASON, statusBeforeRejection: a.status
        }
      });
      if (count === 1) thanked.push(a);
    }
    await audit.recordMany(thanked.map((a) => ({
      entityType: 'Application', entityId: a.id, action: WHY[reason], actor,
      before: { status: a.status }, after: { status: 'Rejected' }, fields: ['status']
    })));
    for (const a of thanked) {
      await notifyCandidate(a.candidateId, 'ApplicationRejected', thankYou(vacancy.title))
        .catch((err) => console.error(`Regret to candidate ${a.candidateId} failed:`, err.message));
    }
    return thanked.length;
  } catch (err) {
    console.error(`Thanking the pool of vacancy ${vacancy?.id} failed:`, err.message);
    return 0;
  }
}

module.exports = { POOL_STATUSES, COMMITTEE_NOT_PASSED, countToThank, thankPool };
