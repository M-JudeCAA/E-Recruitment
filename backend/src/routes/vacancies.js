const express = require('express');
const excoDecisions = require('../services/excoDecisionService');
const controller = require('../controllers/vacancyController');
const exportController = require('../controllers/exportController');
const requisitionController = require('../controllers/requisitionController');
const { uploadRequisition, uploadSignedRequisition, uploadSupportingDocument, uploadAdvertEvidence } = require('../middleware/upload');
const excoShortlistController = require('../controllers/excoShortlistController');
const batchController = require('../controllers/vacancyReviewBatchController');
const { authenticate, optionalAuthenticate, requireStaffRole } = require('../middleware/auth');
const { guardVacancy, vacancyFrom } = require('../middleware/applicantConflict');

const router = express.Router();

// Step 1 of creating a vacancy: upload the EXCO-approved, signed requisition
// and get the form pre-filled from it. create() refuses without one.
router.post('/requisition', authenticate, requireStaffRole('HR_Officer'), uploadRequisition.single('document'), requisitionController.read);
// ... and the scan of it as EXCO signed it, kept alongside (also required).
router.post('/requisition/signed-copy', authenticate, requireStaffRole('HR_Officer'), uploadSignedRequisition.single('document'), requisitionController.uploadSignedCopy);
// Replacing an existing vacancy's signed copy: anyone in HR before approval,
// a Senior HR Officer+ with a reason after (requisitionSignedCopyService).
router.put('/:id/requisition/signed-copy', authenticate, requireStaffRole('HR_Officer'), guardVacancy(vacancyFrom.param('id')),
  uploadSignedRequisition.single('document'), requisitionController.replaceSignedCopy);
router.get('/:id/requisition/signed-copy/history', authenticate, requireStaffRole('HR_Officer'), guardVacancy(vacancyFrom.param('id')),
  requisitionController.signedCopyHistory);
router.post('/', authenticate, requireStaffRole('HR_Officer'), controller.create);
router.patch('/:id', authenticate, requireStaffRole('HR_Officer'), guardVacancy(vacancyFrom.param('id')), controller.update);
// Multipart: evidence of the advert (`evidence`, up to 5 files) with the reason.
router.patch('/:id/close', authenticate, requireStaffRole('Principal_HR_Officer'), guardVacancy(vacancyFrom.param('id')), uploadAdvertEvidence.array('evidence', 5), controller.close);
// Thank-yous held until the job is closed (heldRegretService): how many,
// and a Principal HR Officer sending them - for a vacancy left closed with
// no one appointed, or when HR decides the candidates should hear now.
router.get('/:id/held-regrets', authenticate, requireStaffRole('HR_Officer'), guardVacancy(vacancyFrom.param('id')), controller.heldRegrets);
router.post('/:id/held-regrets', authenticate, requireStaffRole('Principal_HR_Officer'), guardVacancy(vacancyFrom.param('id')), controller.sendHeldRegrets);
router.post('/:id/advert-evidence', authenticate, requireStaffRole('Senior_HR_Officer'), guardVacancy(vacancyFrom.param('id')), uploadAdvertEvidence.array('evidence', 5), controller.addAdvertEvidence);
// REMOVED: the /:id/review route (and its Senior HR Officer check-by
// gate) - the vacancy workflow simplified from 5-tier to 2-tier, and the
// new flow has no review step. This scoping is deliberately narrow: only
// vacancy approval changed. Application screening's Begin Review (below)
// is a separate, unrelated feature and is untouched.
router.patch('/:id/begin-review', authenticate, requireStaffRole('Senior_HR_Officer'), guardVacancy(vacancyFrom.param('id')), batchController.beginReview);
// HR Officer creates, then a Principal HR Officer, Manager or Director
// approves directly. Re-opening a closed vacancy (the same endpoint) stays
// Manager+, checked in the controller.
router.patch('/:id/approve', authenticate, requireStaffRole('Principal_HR_Officer'), guardVacancy(vacancyFrom.param('id')), controller.approve);
// The approver's other answers - both need a comment (FR-ATS-009). A
// returned vacancy is revised and resubmitted by HR; a rejected one is final.
router.patch('/:id/return', authenticate, requireStaffRole('Principal_HR_Officer'), guardVacancy(vacancyFrom.param('id')), controller.returnForRevision);
router.patch('/:id/reject', authenticate, requireStaffRole('Principal_HR_Officer'), guardVacancy(vacancyFrom.param('id')), controller.reject);
router.patch('/:id/resubmit', authenticate, requireStaffRole('HR_Officer'), guardVacancy(vacancyFrom.param('id')), controller.resubmit);
// Internal <-> External transition. Same tier as approval itself:
// only a Principal HR Officer, Manager or Director can call this at all,
// which is what makes their call to it constitute the required approval -
// no separate propose step.
router.patch('/:id/transition-posting-type', authenticate, requireStaffRole('Principal_HR_Officer'), guardVacancy(vacancyFrom.param('id')), controller.transitionPostingType);
// NEW - readvertise a closed vacancy as a brand new one. Same tier as
// create(), since this is functionally "create a new vacancy" (it goes
// through PendingApproval -> approve again, not a direct reopen).
router.post('/:id/readvertise', authenticate, requireStaffRole('HR_Officer'), guardVacancy(vacancyFrom.param('id')), controller.readvertise);
router.get('/', optionalAuthenticate, controller.listPublic);
router.get('/admin', authenticate, requireStaffRole('HR_Officer'), controller.listForAdmin);
router.get('/:id/progress', authenticate, requireStaffRole('HR_Officer'), guardVacancy(vacancyFrom.param('id')), controller.progress);
// optionalAuthenticate (not plain, unauthenticated) so getOne can tell a
// staff caller (staffApiClient always sends a Bearer token) from a
// candidate/guest one and hide HR-only fields accordingly - see that
// function's own comment.
router.get('/:id', optionalAuthenticate, controller.getOne);
// EXCO's approval of the interview shortlist: the sheet to print, and the
// signed copy attached afterwards (required before a first interview).
router.get('/:id/exco-shortlist', authenticate, requireStaffRole('HR_Officer'), guardVacancy(vacancyFrom.param('id')), excoShortlistController.get);
router.post('/:id/exco-shortlist', authenticate, requireStaffRole('HR_Officer'), guardVacancy(vacancyFrom.param('id')),
  ...excoDecisions.uploads, excoShortlistController.attach);
// EXCO's minute for a decision recorded without it (17 Dec 2026) - needed
// before the vacancy can close. Multipart: minute.
router.post('/:id/exco-decisions/:decisionId/minute', authenticate, requireStaffRole('HR_Officer'), guardVacancy(vacancyFrom.param('id')),
  ...excoDecisions.uploads, excoShortlistController.addMinute);
router.get('/:id/applications', authenticate, requireStaffRole('HR_Officer'), guardVacancy(vacancyFrom.param('id')), controller.listApplications);
// Spreadsheet of every applicant - the shortlisting report (FR-ATS-053).
router.get('/:id/export/shortlisting-report', authenticate, requireStaffRole('HR_Officer'), guardVacancy(vacancyFrom.param('id')), exportController.shortlistReport);
// Saving a shortlist ranking is the actual "review & shortlist candidates"
// action, so it requires Senior HR Officer+, same as shortlist/interview
// routes - unlike listApplications just above, which is a read-only view.
router.post('/:id/rank', authenticate, requireStaffRole('Senior_HR_Officer'), guardVacancy(vacancyFrom.param('id')), controller.saveRanking);

module.exports = router;
