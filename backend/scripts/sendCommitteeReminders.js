// Run on a schedule (the scheduler worker, or cron), not as an in-process
// timer inside the API - same reasoning as scripts/checkSlaEscalations.js.
// 0 * * * * cd /path/to/backend && node scripts/sendCommitteeReminders.js
//
// Shortlisting committee members have no account and no bell - their link
// page shows what is waiting for them ("What needs you"), and this sends the
// same list by email (16 Dec 2026): once a working day from 08:00
// APP_TIMEZONE, to each member of an exercise at rating or the joint review
// with something waiting (shortlistPanelController.pendingFor) - ratings to
// finish and submit, disputed items to review before the chair ends the
// discussion, items to rule on, the exercise to close. Not on the day the
// current stage started (they were just emailed), nor once their access has
// ended. ShortlistMember.remindedAt is the guard, claimed before sending.
require('dotenv').config();
const prisma = require('../src/config/db');
const model = require('../src/models/shortlistCommitteeModel');
const vacancyModel = require('../src/models/vacancyModel');
const { localDay } = require('../src/utils/interviewFormat');

const REMIND_FROM_HOUR = 8;

function workingMorning(now) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: process.env.APP_TIMEZONE || 'Africa/Kampala', weekday: 'short', hour: 'numeric', hourCycle: 'h23'
  }).formatToParts(now).map((p) => [p.type, p.value]));
  return !['Sat', 'Sun'].includes(parts.weekday) && Number(parts.hour) >= REMIND_FROM_HOUR;
}

async function run(now = new Date()) {
  if (!workingMorning(now)) return 'Committee reminders: not a working morning.';
  // Required here, not at the top: the controllers load the app's services.
  const { computeRanking, emailMember } = require('../src/controllers/shortlistCommitteeController');
  const { pendingFor, disputesFor } = require('../src/controllers/shortlistPanelController');
  const today = localDay(now);
  const exercises = await prisma.shortlistExercise.findMany({
    where: { status: { in: ['Rating', 'Moderation'] }, OR: [{ accessExpiresAt: null }, { accessExpiresAt: { gt: now } }] },
    // Only who holds a seat now - not a member who handed theirs over.
    include: { members: { where: { replacedAt: null } }, decisions: true }
  }) || [];
  let sent = 0;
  for (const exercise of exercises) {
    const startedAt = exercise.status === 'Rating' ? exercise.ratingOpenedAt : exercise.moderationStartedAt;
    if (startedAt && localDay(startedAt) === today) continue;
    const ranking = await computeRanking(exercise);
    const given = new Set(ranking.assignments.map((a) => a.memberId));
    const raters = exercise.members.filter((m) => given.has(m.id)).map((m) => ({ assigned: 1, submitted: Boolean(m.submittedAt) }));
    const stillDisputed = ranking.rows.filter((r) => r.band === 'Disputed').length;
    let vacancy = null;
    for (const member of exercise.members) {
      if (member.remindedAt && localDay(member.remindedAt) === today) continue;
      try {
        const assignments = await model.findMemberAssignments(member.id);
        const disputes = exercise.status === 'Moderation' ? await disputesFor(exercise, member, ranking) : [];
        const pending = pendingFor(exercise, member, { assignments, disputes, raters, stillDisputed });
        if (!pending.length) continue;
        // Claim it first, so a reminder is never sent twice.
        const claimed = await prisma.shortlistMember.updateMany({ where: { id: member.id, remindedAt: member.remindedAt }, data: { remindedAt: now } });
        if (!claimed.count) continue;
        vacancy = vacancy || await vacancyModel.findById(exercise.vacancyId);
        if (await emailMember(member, vacancy, exercise, 'reminder', { pending: pending.map((p) => p.text) })) sent += 1;
      } catch (err) {
        console.error(`Committee reminder to member ${member.id} failed:`, err.message);
      }
    }
  }
  return `Committee reminders complete. ${sent} reminder(s) sent.`;
}

module.exports = { run, workingMorning };

if (require.main === module) {
  require('../src/utils/jobRunner').runAsScript('sendCommitteeReminders', run);
}
