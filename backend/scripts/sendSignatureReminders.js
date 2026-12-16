// Run on a schedule (the scheduler worker, or cron), not as an in-process
// timer inside the API - same reasoning as scripts/checkSlaEscalations.js.
// 0 * * * * cd /path/to/backend && node scripts/sendSignatureReminders.js
//
// Reports signed electronically (17 Dec 2026): once a working day from 08:00
// APP_TIMEZONE, every member who hasn't yet signed the report of a closed
// shortlisting exercise, interview panel or cut-off stage is reminded by
// email, with their link - not on the day the report was made (they were
// just asked), and not for a report superseded by a later close or older
// than REMIND_FOR_DAYS. ExerciseReport.remindedOn is the guard, claimed
// before sending (reportSigningService.claimReminder).
require('dotenv').config();
const prisma = require('../src/config/db');
const signing = require('../src/services/reportSigningService');
const { workingMorning } = require('./sendCommitteeReminders');

const REMIND_FOR_DAYS = 30;

// The member behind a signer key, with what their emailer needs.
async function reminderFor(key) {
  const [scope, rawId] = key.split(':');
  const id = Number(rawId);
  if (scope === 'committee') {
    const member = await prisma.shortlistMember.findUnique({ where: { id }, include: { exercise: { include: { vacancy: true } } } });
    if (!member) return null;
    const { emailMember } = require('../src/controllers/shortlistCommitteeController');
    return () => emailMember(member, member.exercise.vacancy, member.exercise, 'signReminder');
  }
  if (scope === 'interview') {
    const panelist = await prisma.interviewPanelist.findUnique({ where: { id }, include: { panel: { include: { vacancy: true } } } });
    if (!panelist) return null;
    const { emailPanelist } = require('../src/controllers/interviewPanelController');
    return () => emailPanelist(panelist, panelist.panel.vacancy, panelist.panel, { signReminder: true });
  }
  if (scope === 'stage') {
    const assessor = await prisma.selectionStageAssessor.findUnique({ where: { id }, include: { stage: { include: { vacancy: true } } } });
    if (!assessor) return null;
    const { emailAssessor } = require('../src/controllers/selectionStageController');
    return () => emailAssessor(assessor, assessor.stage, assessor.stage.vacancy, { signReminder: true });
  }
  return null;
}

async function run(now = new Date()) {
  if (!workingMorning(now)) return 'Signature reminders: not a working morning.';
  const reports = await prisma.exerciseReport.findMany({
    where: { supersededAt: null, frozenAt: { gt: new Date(now.getTime() - REMIND_FOR_DAYS * 86400000) } },
    include: { signatures: true }
  }) || [];
  let sent = 0;
  for (const report of reports) {
    const unsigned = signing.status(report).signers.filter((s) => !s.signedAt);
    if (!unsigned.length) continue;
    if (!(await signing.claimReminder(report, now))) continue;
    for (const s of unsigned) {
      try {
        const remind = await reminderFor(s.key);
        if (remind && (await remind()) !== false) sent += 1;
      } catch (err) {
        console.error(`Signature reminder to ${s.key} failed:`, err.message);
      }
    }
  }
  return `Signature reminders complete. ${sent} reminder(s) sent.`;
}

module.exports = { run };

if (require.main === module) {
  require('../src/utils/jobRunner').runAsScript('sendSignatureReminders', run);
}
