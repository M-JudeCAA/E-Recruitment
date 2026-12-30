// How a refusal from the API is shown (UAT, 3 Dec 2026). Most errors stay
// inline, where the action was (components/Alert brings them into view). A
// refusal that stops the action outright - the person can't do this, or the
// record changed under them - is shown in a dialog instead, so it can't be
// missed, saying why and what to do next.

// code -> { title, next }: next is the "what now" line under the message.
export const BLOCKING_ERRORS = {
  HANDOVER_DECIDED: {
    title: 'Already dealt with',
    next: 'Someone else has approved, refused or withdrawn this handover. The page now shows where it stands.'
  },
  HANDOVER_PENDING: {
    title: 'A handover is already waiting',
    next: 'A Principal HR Officer approves or refuses the one waiting first - or whoever asked for it withdraws it.'
  },
  HANDOVER_NEEDS_PHRO: {
    title: 'A Principal HR Officer approves handovers',
    next: 'Send it for approval instead - a Principal HR Officer, Manager or Director approves it.'
  },
  SEAT_HANDED_OVER: {
    title: 'That place has been handed over',
    next: 'Someone has already taken over this place. Refresh the page to see who.'
  },
  EXCO_ORDER: {
    title: 'EXCO set the order of appointment',
    next: 'EXCO changed the order on the interview report. Keep the candidates it placed in its order on the merit list.'
  },
  READ_ONLY: {
    title: 'Read-only access',
    next: 'Your Audit & QA account can see everything but not change anything. Ask HR to make the change.'
  },
  AUDITOR_SEPARATE: {
    title: 'Keep the duties separate',
    next: 'An Audit & QA account has no HR role and no system administrator rights. Use a separate account for each.'
  },
  SCORED_BY_PANEL: {
    title: 'Scored by the interview panel',
    next: 'This interview is scored in the system by the vacancy’s interview panel. Its result is written when HR closes the panel, on the vacancy’s Interviews tab.'
  },
  PANEL_NOT_CLOSED: {
    title: 'The interview panel is still scoring',
    next: 'Close the interview panel on the Interviews tab, print its report and attach EXCO’s approval - then propose the merit list.'
  },
  EXCO_REPORT_APPROVAL_REQUIRED: {
    title: 'EXCO hasn’t approved the interview report yet',
    next: 'Print the oral interview report on the Interviews tab, have EXCO approve it, and attach the signed copy. The merit list follows it.'
  },
  PANEL_NOT_READY: {
    title: 'The interview panel can’t close yet',
    next: 'Finish what is listed above, then close the panel.'
  },
  SELF_APPROVAL: {
    title: 'Someone else must approve this',
    next: 'You raised or submitted this item, so another approver has to decide it. It is in their Inbox.'
  },
  SELF_VERIFICATION: {
    title: 'Someone else must check this',
    next: 'Your own employment details are checked by another member of HR.'
  },
  APPLICANT_CONFLICT: {
    title: 'You applied for this vacancy',
    next: 'Staff who applied for a vacancy can\'t work on it. Its work stays with the rest of HR.'
  },
  VACANCY_CHANGED: { title: 'The vacancy changed', next: 'Someone changed it after you opened it. Reload, look at it again, then decide.' },
  OFFER_CHANGED: { title: 'The offer changed', next: 'The terms were revised after you opened it. Reload, look at them again, then decide.' },
  MERIT_LIST_CHANGED: { title: 'The merit list changed', next: 'Someone changed it after you opened it. Reload, look at it again, then decide.' },
  CHECK_CHANGED: { title: 'This check changed', next: 'The candidate or someone in HR changed it meanwhile. Reload and look again.' },
  NOMINATION_NOT_APPROVED: { title: 'The committee isn\'t approved yet', next: 'The DHRA approves the committee before rating can open.' },
  EXCO_APPROVAL_REQUIRED: { title: 'EXCO hasn\'t approved the shortlist', next: 'Record EXCO\'s decision on the Interviews step first.' },
  EXCO_MINUTE_MISSING: { title: 'EXCO\'s minute is missing', next: 'Attach EXCO\'s minute to each decision listed - in EXCO\'s decisions on the Interviews tab - then close the vacancy.' },
  MINUTE_REQUIRED: { title: 'EXCO\'s minute is needed', next: 'Ending the recruitment closes the vacancy, so attach EXCO\'s minute with the decision.' },
  EXCO_SHORTLIST_DECISION_REQUIRED: { title: 'EXCO hasn\'t decided on the shortlist yet', next: 'Record EXCO\'s decision on the shortlisting report first; the interview panel follows it.' },
  PANEL_NOT_APPROVED: { title: 'The interview panel isn\'t approved yet', next: 'Set up the interview panel and have the DHRA approve it; then book the interviews.' },
  STAGES_NOT_DECIDED: { title: 'A cut-off stage is still open', next: 'Interviews follow the cut-off stages: finish each stage and record EXCO\'s decision on its report first.' },
  PREVIOUS_STAGE_NOT_DECIDED: { title: 'The stage before is still open', next: 'Stages run one at a time: record EXCO\'s decision on the earlier stage first.' },
  INTERVIEWS_BOOKED: { title: 'Interviews are already booked', next: 'Cut-off stages come before the interviews, so one can\'t be added now.' },
  STAGE_NOT_READY: { title: 'Some results are missing', next: 'Record a result for everyone at the stage, or mark them absent, then close it.' },
  NO_ASSESSORS: { title: 'No assessors yet', next: 'Add the assessors who will record the results, then invite the candidates.' },
  NOBODY_TO_INVITE: { title: 'Nobody to invite', next: 'Nobody is left in the running for this vacancy.' },
  ASSESSOR_IS_APPLICANT: { title: 'This person applied for the vacancy', next: 'Choose someone who did not apply to assess its candidates.' },
  MERIT_FROM_EXCO: { title: 'The merit list is EXCO\'s decision', next: 'It is set when EXCO\'s decision on the interview report is recorded - nothing to propose or approve here.' },
  NOBODY_PASSED: { title: 'Nobody passed', next: 'Close the vacancy, and readvertise it if the post is still needed.' },
  OFFER_NOT_CHECKED: { title: 'The offer hasn\'t been checked', next: 'A Manager checks the offer before a Director approves it.' },
  REOPEN_NEEDS_MANAGER: { title: 'A Manager must re-open this', next: null },
  ACCEPTED_OFFER_NEEDS_MANAGER: { title: 'A Manager must withdraw an accepted offer', next: null },
  HEADCOUNT_EXCEPTION_NEEDS_DIRECTOR: { title: 'A Director must approve this', next: null },
  SIGNED_COPY_NEEDS_SENIOR: { title: 'A Senior HR Officer must do this', next: null },
  EMPLOYMENT_NOT_VERIFIED: { title: 'Your employment isn\'t verified yet', next: 'HR checks your UCAA employment details first. You can choose "Submit when verified" instead.' },
  EVIDENCE_REQUIRED: { title: 'Evidence is missing', next: 'Upload these on the Documents step, then submit again.' },
  PROOF_REQUIRED: { title: 'Proof is missing on your profile', next: 'Open these on My profile, attach the proof, then submit again.' },
  REFEREES_INVALID: { title: 'Check your referees', next: 'Correct these on the Referees step, then submit again.' }
};

// { message, code, items } from an axios error. items: the list some
// refusals carry (missing evidence, referee problems, eligibility reasons).
export function apiError(err, fallback = 'That did not work - please try again') {
  const data = err?.response?.data || {};
  const raw = data.missing || data.problems || data.reasons || null;
  const items = Array.isArray(raw)
    ? raw.map((i) => (typeof i === 'string' ? i : i?.label || i?.message || i?.error || '')).filter(Boolean)
    : [];
  return { message: data.error || fallback, code: data.code || null, items };
}

export function blockingError(err) {
  const error = apiError(err);
  if (!error.code || !BLOCKING_ERRORS[error.code]) return null;
  // Some messages spell the list out too ("... required. Referee 1: ...",
  // "Please upload the evidence for: a; b") - the dialog lists it once.
  let { message } = error;
  if (error.items.length) {
    const at = message.indexOf(error.items[0]);
    if (at > 0) message = message.slice(0, at).replace(/[\s:]+$/, '') || message;
  }
  return { ...BLOCKING_ERRORS[error.code], ...error, message };
}
