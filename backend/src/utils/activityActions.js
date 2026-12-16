// What each change request is, in plain words, for the activity log
// (services/activityLogService.js) - keyed by method and route pattern.
// A route missing here is described from its pattern (describeRoute), so
// adding a route never breaks the log - but give it words here.

const ACTIONS = {
  // Signing in
  'POST /api/staff/auth/entra': 'Staff sign-in (Microsoft)',
  'POST /api/staff/auth/login': 'Staff sign-in (password)',
  'POST /api/candidates/auth/entra': 'Candidate sign-in (Microsoft)',
  'POST /api/candidates/auth/login': 'Candidate sign-in (password)',
  'POST /api/candidates/auth/register': 'Candidate registration',
  'POST /api/candidates/auth/forgot-password': 'Candidate password reset requested',
  'POST /api/candidates/auth/reset-password': 'Candidate password reset',

  // Applications
  'POST /api/applications': 'Application draft started',
  'PATCH /api/applications/:id/submit': 'Application submitted',
  'PATCH /api/applications/:id/withdraw': 'Application withdrawn',
  'POST /api/applications/:id/documents': 'Application document uploaded',
  'DELETE /api/applications/:id/documents/:documentId': 'Application document removed',
  'PATCH /api/applications/:id/shortlist': 'Applicant proposed for the interview shortlist',
  'PATCH /api/applications/:id/reject': 'Application rejected',
  'PATCH /api/applications/:id/reinstate': 'Application reinstated',
  'POST /api/applications/vacancies/:vacancyId/approve-shortlist': 'Interview shortlist approved',
  'POST /api/applications/vacancies/:vacancyId/merit-list': 'Merit list proposed',
  'POST /api/applications/vacancies/:vacancyId/merit-list/approve': 'Merit list approved',
  'PATCH /api/verification/candidates/:candidateId/verify': 'Internal candidate employment checked',

  // Offers and hires
  'POST /api/applications/:id/recommend-offer': 'Offer recommended',
  'PATCH /api/applications/offers/:offerId': 'Offer revised',
  'PATCH /api/applications/offers/:offerId/approve': 'Offer approved and issued',
  'PATCH /api/applications/offers/:offerId/return': 'Offer returned for revision',
  'PATCH /api/applications/offers/:offerId/accept': 'Offer accepted by the candidate',
  'PATCH /api/applications/offers/:offerId/decline': 'Offer declined by the candidate',
  'PATCH /api/applications/offers/:offerId/withdraw': 'Offer withdrawn',
  'POST /api/applications/offers/:offerId/hire': 'Marked as hired',
  'DELETE /api/applications/offers/:offerId/hire': 'Hire cancelled',
  'POST /api/applications/offers/:offerId/hire/retry': 'Hire re-sent to the HRIS',

  // Vacancies
  'POST /api/vacancies/requisition': 'Requisition uploaded and read',
  'POST /api/vacancies/requisition/signed-copy': 'Signed requisition uploaded',
  'PUT /api/vacancies/:id/requisition/signed-copy': 'Signed requisition copy replaced',
  'POST /api/vacancies': 'Vacancy created',
  'PATCH /api/vacancies/:id': 'Vacancy edited',
  'PATCH /api/vacancies/:id/close': 'Vacancy closed',
  'POST /api/vacancies/:id/advert-evidence': 'Advert evidence added',
  'POST /api/vacancies/:id/held-regrets': 'Held thank-you messages sent to unsuccessful candidates',
  'PATCH /api/vacancies/:id/begin-review': 'Review of applications begun',
  'PATCH /api/vacancies/:id/approve': 'Vacancy approved',
  'PATCH /api/vacancies/:id/return': 'Vacancy returned for revision',
  'PATCH /api/vacancies/:id/reject': 'Vacancy rejected',
  'PATCH /api/vacancies/:id/resubmit': 'Vacancy resubmitted for approval',
  'PATCH /api/vacancies/:id/transition-posting-type': 'Vacancy posting type changed',
  'POST /api/vacancies/:id/readvertise': 'Vacancy readvertised',
  'POST /api/vacancies/:id/exco-shortlist': 'EXCO shortlist approval attached',
  'POST /api/vacancies/:id/exco-decisions/:decisionId/minute': 'EXCO minute attached to a decision',
  'POST /api/vacancies/:id/rank': 'Interview shortlist ranked and proposed',
  'POST /api/vacancy-drafts': 'Vacancy draft saved',
  'DELETE /api/vacancy-drafts/:id': 'Vacancy draft deleted',

  // Interviews
  'POST /api/interviews/vacancies/:vacancyId/plan': 'Interview session planned (dry run)',
  'POST /api/interviews/vacancies/:vacancyId/sessions': 'Interview session booked',
  'POST /api/interviews/applications/:applicationId/interviews': 'Interview scheduled',
  'PATCH /api/interviews/panel-members/:panelMemberId': 'Interview panelist edited',
  'DELETE /api/interviews/panel-members/:panelMemberId': 'Interview panelist removed',
  'PATCH /api/interviews/:interviewId': 'Interview details edited',
  'PATCH /api/interviews/:interviewId/reschedule': 'Interview rescheduled',
  'PATCH /api/interviews/:interviewId/cancel': 'Interview cancelled',
  'PATCH /api/interviews/:interviewId/no-show': 'Interview marked no-show',
  'POST /api/interviews/:interviewId/panel-members': 'Interview panelist added',
  'PATCH /api/interviews/:interviewId/results': 'Interview results recorded',
  'PATCH /api/candidates/me/interviews/:id/respond': 'Candidate answered an interview invitation',

  // Candidate profile
  'PUT /api/candidates/me': 'Candidate profile updated',
  'POST /api/candidates/me/work-experience': 'Candidate work experience added',
  'PUT /api/candidates/me/work-experience/:id': 'Candidate work experience edited',
  'DELETE /api/candidates/me/work-experience/:id': 'Candidate work experience removed',
  'POST /api/candidates/me/education': 'Candidate education added',
  'PUT /api/candidates/me/education/:id': 'Candidate education edited',
  'DELETE /api/candidates/me/education/:id': 'Candidate education removed',
  'POST /api/candidates/me/certificates': 'Candidate certificate added',
  'PUT /api/candidates/me/certificates/:id': 'Candidate certificate edited',
  'DELETE /api/candidates/me/certificates/:id': 'Candidate certificate removed',
  'POST /api/candidates/me/exam-grades': 'Candidate exam grade added',
  'PUT /api/candidates/me/exam-grades/:id': 'Candidate exam grade edited',
  'DELETE /api/candidates/me/exam-grades/:id': 'Candidate exam grade removed',
  'PUT /api/candidates/me/internal-profile': 'Candidate UCAA employment details updated',
  'PUT /api/candidates/me/photo': 'Candidate photo uploaded',
  'DELETE /api/candidates/me/photo': 'Candidate photo removed',
  'POST /api/candidates/me/data-requests': 'Candidate asked for their data to be erased',
  'PUT /api/candidates/me/email-preferences': 'Candidate changed their email settings',
  'PUT /api/candidates/email-preferences/:token': 'Candidate changed their email settings from the emailed link',
  'POST /api/candidates/email-preferences/:token/unsubscribe': 'Candidate unsubscribed from notice emails (one click)',
  'POST /api/candidates/me/parse-cv': 'Candidate CV read to fill in the profile',

  // Shortlisting committee
  'POST /api/shortlist-committee/vacancies/:vacancyId': 'Shortlisting committee set up',
  'PATCH /api/shortlist-committee/vacancies/:vacancyId': 'Shortlisting committee assessment sheet edited',
  'POST /api/shortlist-committee/vacancies/:vacancyId/nomination/submit': 'Committee submitted to the DHRA',
  'POST /api/shortlist-committee/vacancies/:vacancyId/nomination/approve': 'Committee approved by the DHRA',
  'POST /api/shortlist-committee/vacancies/:vacancyId/nomination/return': 'Committee returned by the DHRA',
  'POST /api/shortlist-committee/vacancies/:vacancyId/members': 'Committee member added',
  'PATCH /api/shortlist-committee/vacancies/:vacancyId/members/:memberId': 'Committee member edited',
  'DELETE /api/shortlist-committee/vacancies/:vacancyId/members/:memberId': 'Committee member removed',
  'POST /api/shortlist-committee/vacancies/:vacancyId/members/:memberId/link': 'Committee member link re-sent',
  'POST /api/shortlist-committee/vacancies/:vacancyId/open': 'Committee rating opened',
  'POST /api/shortlist-committee/vacancies/:vacancyId/sheet/lock': 'Assessment sheet locked by HR',
  'DELETE /api/shortlist-committee/vacancies/:vacancyId/sheet/lock': 'Assessment sheet unlocked by HR',
  'POST /api/shortlist-committee/vacancies/:vacancyId/assignments': 'Committee rater added',
  'PUT /api/shortlist-committee/vacancies/:vacancyId/acting-chairs': 'Committee acting chair named',
  'POST /api/shortlist-committee/vacancies/:vacancyId/moderation': 'Committee moved to moderation',
  'POST /api/shortlist-committee/vacancies/:vacancyId/close': 'Committee exercise closed',
  'POST /api/shortlist-committee/vacancies/:vacancyId/send-to-dhra': 'Interview shortlist sent to the DHRA for EXCO',
  'POST /api/shortlist-panel/:token/code': 'Committee member asked for a sign-in code',
  'POST /api/shortlist-panel/:token/verify': 'Committee member entered a sign-in code',
  'POST /api/shortlist-panel/:token/entra': 'Committee member signed in with Microsoft',
  'DELETE /api/shortlist-panel/:token/session': 'Committee member signed out',
  'PUT /api/shortlist-panel/:token/applicants/:applicationId/revise': 'Committee member changed their vote at the joint review',
  'PUT /api/shortlist-panel/:token/applicants/:applicationId/ratings': 'Committee member rated an applicant',
  'POST /api/shortlist-panel/:token/applicants/:applicationId/conflict': 'Committee member stood down from an applicant',
  'POST /api/shortlist-panel/:token/submit': 'Committee member submitted their ratings',
  'PUT /api/shortlist-panel/:token/decisions': 'Committee chair ruled on disputed items',
  'POST /api/shortlist-panel/:token/rulings/start': 'Committee chair ended the discussion at the joint review',
  'DELETE /api/shortlist-panel/:token/rulings/start': 'Committee chair reopened the discussion at the joint review',
  'POST /api/shortlist-panel/:token/decisions/withdraw': 'Committee chair withdrew a ruling',
  'POST /api/shortlist-panel/:token/report/sign': 'Committee member signed the shortlisting report',
  'POST /api/interview-panel/:token/report/sign': 'Interview panelist signed the interview report',
  'POST /api/stage-panel/:token/report/sign': 'Assessor signed a cut-off stage report',
  'POST /api/seat-handovers': 'Handover of a committee, panel or assessor place asked for',
  'PATCH /api/seat-handovers/:id/approve': 'Handover of a place approved',
  'PATCH /api/seat-handovers/:id/reject': 'Handover of a place refused',
  'DELETE /api/seat-handovers/:id': 'Handover of a place withdrawn',
  'POST /api/shortlist-panel/:token/handover': 'Committee member asked to hand over their place',
  'DELETE /api/shortlist-panel/:token/handover': 'Committee member withdrew their handover',
  'POST /api/interview-panel/:token/handover': 'Panelist asked to hand over their place',
  'DELETE /api/interview-panel/:token/handover': 'Panelist withdrew their handover',
  'POST /api/stage-panel/:token/handover': 'Assessor asked to hand over their place',
  'DELETE /api/stage-panel/:token/handover': 'Assessor withdrew their handover',
  'POST /api/shortlist-panel/:token/close': 'Committee chair or secretary closed the exercise',
  'PATCH /api/shortlist-panel/:token/sheet': 'Committee secretary edited the assessment sheet',
  'POST /api/shortlist-panel/:token/sheet/lock': 'Committee secretary locked the assessment sheet',
  'DELETE /api/shortlist-panel/:token/sheet/lock': 'Committee secretary unlocked the assessment sheet',
  'POST /api/shortlist-panel/:token/open': 'Committee chair opened rating',
  'POST /api/shortlist-panel/:token/moderation': 'Committee chair started the joint review',
  // Interview panel (scoring in the system)
  'POST /api/interview-panels/vacancies/:vacancyId': 'Interview panel set up',
  'POST /api/selection-stages/vacancies/:vacancyId': 'Cut-off stage added',
  'PATCH /api/selection-stages/:stageId': 'Cut-off stage changed',
  'DELETE /api/selection-stages/:stageId': 'Cut-off stage removed',
  'POST /api/selection-stages/:stageId/assessors': 'Cut-off stage assessor added',
  'DELETE /api/selection-stages/:stageId/assessors/:assessorId': 'Cut-off stage assessor removed',
  'POST /api/selection-stages/:stageId/assessors/:assessorId/link': 'New link sent to a cut-off stage assessor',
  'POST /api/selection-stages/:stageId/invite': 'Candidates invited to a cut-off stage',
  'PUT /api/selection-stages/:stageId/results/:applicationId': 'Cut-off stage result recorded',
  'POST /api/selection-stages/:stageId/close': 'Cut-off stage closed',
  'POST /api/selection-stages/:stageId/exco-decision': 'EXCO decision on a cut-off stage recorded',
  'POST /api/stage-panel/:token/code': 'Cut-off stage assessor asked for a sign-in code',
  'POST /api/stage-panel/:token/verify': 'Cut-off stage assessor entered a sign-in code',
  'POST /api/stage-panel/:token/entra': 'Cut-off stage assessor signed in with Microsoft',
  'DELETE /api/stage-panel/:token/session': 'Cut-off stage assessor signed out',
  'PUT /api/stage-panel/:token/candidates/:applicationId': 'Cut-off stage result saved by an assessor',
  'PATCH /api/interview-panels/vacancies/:vacancyId': 'Interview score sheet edited',
  'POST /api/interview-panels/vacancies/:vacancyId/sheet/lock': 'Interview score sheet locked by HR',
  'DELETE /api/interview-panels/vacancies/:vacancyId/sheet/lock': 'Interview score sheet unlocked by HR',
  'POST /api/interview-panels/vacancies/:vacancyId/nomination/submit': 'Interview panel submitted to the DHRA',
  'POST /api/interview-panels/vacancies/:vacancyId/nomination/approve': 'Interview panel approved by the DHRA',
  'POST /api/interview-panels/vacancies/:vacancyId/nomination/return': 'Interview panel returned by the DHRA',
  'POST /api/interview-panels/vacancies/:vacancyId/panelists': 'Interview panelist added',
  'PATCH /api/interview-panels/vacancies/:vacancyId/panelists/:panelistId': 'Interview panelist edited',
  'DELETE /api/interview-panels/vacancies/:vacancyId/panelists/:panelistId': 'Interview panelist removed',
  'POST /api/interview-panels/vacancies/:vacancyId/panelists/:panelistId/link': 'Interview panelist link re-sent',
  'POST /api/interview-panels/vacancies/:vacancyId/open': 'Interview panel scoring opened',
  'PUT /api/interview-panels/vacancies/:vacancyId/rounds/:roundId/assessments/:assessmentId': 'Interview assessment mark recorded',
  'PUT /api/interview-panel/:token/candidates/:roundId/assessments/:assessmentId': 'Interview assessment mark recorded by the panel secretary',
  'POST /api/interview-panels/vacancies/:vacancyId/close': 'Interview panel closed',
  'POST /api/interview-panels/vacancies/:vacancyId/exco-approval': 'EXCO approval of the interview report attached',
  'POST /api/interview-panels/vacancies/:vacancyId/exco-decision': 'EXCO decision on the interview report recorded',
  'POST /api/interview-panel/:token/code': 'Interview panelist asked for a sign-in code',
  'POST /api/interview-panel/:token/verify': 'Interview panelist entered a sign-in code',
  'POST /api/interview-panel/:token/entra': 'Interview panelist signed in with Microsoft',
  'DELETE /api/interview-panel/:token/session': 'Interview panelist signed out',
  'PUT /api/interview-panel/:token/candidates/:roundId/marks': 'Interview panelist saved marks',
  'POST /api/interview-panel/:token/candidates/:roundId/submit': 'Interview panelist submitted marks',
  'POST /api/interview-panel/:token/candidates/:roundId/conflict': 'Interview panelist stood down for a candidate',
  'PUT /api/interview-panel/:token/candidates/:roundId/revise': 'Interview panelist changed their submitted marks',
  'POST /api/interview-panel/:token/close': 'Interview panel chair or secretary closed the panel',
  'PATCH /api/interview-panel/:token/sheet': 'Interview panel secretary edited the score sheet',
  'POST /api/interview-panel/:token/sheet/lock': 'Interview panel secretary locked the score sheet',
  'DELETE /api/interview-panel/:token/sheet/lock': 'Interview panel secretary unlocked the score sheet',
  'POST /api/interview-panel/:token/open': 'Interview panel chair opened scoring',

  // Organisation
  'POST /api/directorates': 'Directorate added',
  'PATCH /api/directorates/:id/approve': 'Directorate approved',
  'PATCH /api/directorates/:id/reject': 'Directorate rejected',
  'PATCH /api/directorates/:id': 'Directorate edited',
  'DELETE /api/directorates/:id': 'Directorate deleted',
  'POST /api/departments': 'Department added',
  'PATCH /api/departments/imports/:importId/approve': 'Organisation import approved',
  'PATCH /api/departments/:id/approve': 'Department approved',
  'PATCH /api/departments/:id/reject': 'Department rejected',
  'PATCH /api/departments/:id': 'Department edited',
  'DELETE /api/departments/:id': 'Department deleted',
  'POST /api/positions': 'Title added',
  'PATCH /api/positions/:id/approve': 'Title approved',
  'PATCH /api/positions/:id/reject': 'Title rejected',
  'PATCH /api/positions/:id': 'Title edited',
  'DELETE /api/positions/:id': 'Title deleted',
  'PUT /api/positions/:id/headcount': 'Positions and filled set for a title',
  'POST /api/org-import/preview': 'Organisation import checked',
  'POST /api/org-import': 'Organisation imported',

  // Accounts, delegations, settings
  'POST /api/staff-users': 'Staff account created',
  'PATCH /api/staff-users/:id': 'Staff account changed',
  'POST /api/staff-users/:id/unlink': 'Staff account unlinked from Microsoft',
  'POST /api/staff-users/:id/entra-group': 'Staff app group update retried',
  'PATCH /api/staff-users/hr-team/:id/role': 'HR role changed by HR Manager',
  'POST /api/delegations': 'Delegation granted',
  'PUT /api/settings/:key': 'Setting changed',
  'PUT /api/documents/templates/:key': 'Document template saved',
  'DELETE /api/documents/templates/:key': 'Document template reset',
  'POST /api/documents/templates/:key/preview': 'Document template previewed',
  'PATCH /api/data-protection/requests/:id/complete': 'Data erasure request completed',
  'PATCH /api/data-protection/requests/:id/refuse': 'Data erasure request refused',

  // Candidates database and email
  'POST /api/talent/tags': 'Candidate tag created',
  'DELETE /api/talent/tags/:tagId': 'Candidate tag deleted',
  'POST /api/talent/candidates/:candidateId/tags': 'Candidate tagged',
  'DELETE /api/talent/candidates/:candidateId/tags/:tagId': 'Candidate tag removed',
  'POST /api/bulk-email/preview': 'Bulk email previewed',
  'POST /api/bulk-email/send': 'Bulk email sent',

  // Applicant feedback
  'POST /api/feedback/application-survey': 'Applicant feedback given'
};

// Requests not worth a row: reading notifications, and the vacancy form's
// auto-save every few seconds (the draft's creation and deletion are kept).
const SKIPPED = new Set([
  'PATCH /api/notifications/read-all',
  'PATCH /api/notifications/:id/read',
  'PATCH /api/candidates/me/notifications/:id/read',
  'PUT /api/vacancy-drafts/:id'
]);

// "POST /api/widgets/:id/frobnicate" -> "Widgets: frobnicate".
function describeRoute(method, route) {
  const parts = String(route || '').replace(/^\/api\//, '').split('/').filter((p) => p && !p.startsWith(':'));
  if (!parts.length) return `${method} request`;
  const what = parts[0].replace(/-/g, ' ');
  const verb = parts.length > 1 ? parts[parts.length - 1].replace(/-/g, ' ') : { POST: 'created', PUT: 'saved', PATCH: 'changed', DELETE: 'deleted' }[method] || method;
  return `${what[0].toUpperCase()}${what.slice(1)}: ${verb}`;
}

function actionFor(method, route) {
  return ACTIONS[`${method} ${route}`] || describeRoute(method, route);
}

const skipped = (method, route) => SKIPPED.has(`${method} ${route}`);

module.exports = { ACTIONS, actionFor, describeRoute, skipped };
