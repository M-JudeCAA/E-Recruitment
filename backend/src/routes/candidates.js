const express = require('express');
const controller = require('../controllers/candidateController');
const notificationController = require('../controllers/candidateNotificationController');
const cvParseController = require('../controllers/cvParseController');
const candidateInterviewController = require('../controllers/candidateInterviewController');
const { authenticate, requireCandidate } = require('../middleware/auth');
const { uploadMemory } = require('../middleware/uploadMemory');
const { uploadPhoto, uploadSupportingDocument } = require('../middleware/upload');
const asyncHandler = require('../utils/asyncHandler');

const documentController = require('../controllers/documentController');
const dataProtectionController = require('../controllers/dataProtectionController');
const emailPreferenceController = require('../controllers/emailPreferenceController');
const { casing } = require('../utils/textCase');
const router = express.Router();

// asyncHandler wraps every action here so a rejected promise (e.g. a
// transient database error) reaches the error-handling middleware in
// server.js and returns a real 500 to the caller, rather than an
// unhandled rejection that only the process-wide safety net in
// server.js catches - which keeps the server alive but leaves this one
// request hanging with no response at all.
router.get('/me', authenticate, requireCandidate, asyncHandler(controller.me));
router.put('/me', authenticate, requireCandidate, casing({ location: 'title', districtOfOrigin: 'title' }), asyncHandler(controller.updateProfile));
router.post('/me/work-experience', authenticate, requireCandidate, casing({ employer: 'title', jobTitle: 'title' }), asyncHandler(controller.addWorkExperience));
router.put('/me/work-experience/:id', authenticate, requireCandidate, casing({ employer: 'title', jobTitle: 'title' }), asyncHandler(controller.updateWorkExperience));
router.delete('/me/work-experience/:id', authenticate, requireCandidate, asyncHandler(controller.deleteWorkExperience));
router.post('/me/education', authenticate, requireCandidate, casing({ institution: 'title', fieldOfStudy: 'title', qualificationOther: 'title' }), asyncHandler(controller.addEducation));
router.put('/me/education/:id', authenticate, requireCandidate, casing({ institution: 'title', fieldOfStudy: 'title', qualificationOther: 'title' }), asyncHandler(controller.updateEducation));
router.delete('/me/education/:id', authenticate, requireCandidate, asyncHandler(controller.deleteEducation));
router.post('/me/certificates', authenticate, requireCandidate, casing({ name: 'title', issuingOrganization: 'title' }), asyncHandler(controller.addCertificate));
router.put('/me/certificates/:id', authenticate, requireCandidate, casing({ name: 'title', issuingOrganization: 'title' }), asyncHandler(controller.updateCertificate));
router.delete('/me/certificates/:id', authenticate, requireCandidate, asyncHandler(controller.deleteCertificate));
router.post('/me/exam-grades', authenticate, requireCandidate, asyncHandler(controller.addExamGrade));
router.put('/me/exam-grades/:id', authenticate, requireCandidate, asyncHandler(controller.updateExamGrade));
router.delete('/me/exam-grades/:id', authenticate, requireCandidate, asyncHandler(controller.deleteExamGrade));
router.put('/me/exam-systems', authenticate, requireCandidate, asyncHandler(controller.setExamSystem));
router.post('/me/trainings', authenticate, requireCandidate, casing({ name: 'title', provider: 'title' }), asyncHandler(controller.addTraining));
router.put('/me/trainings/:id', authenticate, requireCandidate, casing({ name: 'title', provider: 'title' }), asyncHandler(controller.updateTraining));
router.delete('/me/trainings/:id', authenticate, requireCandidate, asyncHandler(controller.deleteTraining));
// The proof on an entry (multipart `document`; one file, a new one replacing it).
for (const [path, kind] of [['education', 'education'], ['certificates', 'certificate'], ['trainings', 'training']]) {
  router.post(`/me/${path}/:id/proof`, authenticate, requireCandidate, uploadSupportingDocument.single('document'), asyncHandler(controller.attachProof(kind)));
  router.delete(`/me/${path}/:id/proof`, authenticate, requireCandidate, asyncHandler(controller.removeProof(kind)));
}
router.put('/me/internal-profile', authenticate, requireCandidate, asyncHandler(controller.updateInternalProfile));
// The departments and positions an internal candidate picks their own from.
router.get('/me/organisation', authenticate, requireCandidate, asyncHandler(controller.organisationChoices));
router.put('/me/photo', authenticate, requireCandidate, uploadPhoto.single('photo'), asyncHandler(controller.updatePhoto));
router.delete('/me/photo', authenticate, requireCandidate, asyncHandler(controller.removePhoto));
router.get('/me/applications', authenticate, requireCandidate, asyncHandler(controller.myApplications));
// A candidate's own interview invitations - confirm, ask for another time, or
// add it to their calendar. See candidateInterviewController.
router.patch('/me/interviews/:id/respond', authenticate, requireCandidate, asyncHandler(candidateInterviewController.respond));
// Their own data: a copy, and requests to erase it (dataProtectionController).
router.get('/me/data-export', authenticate, requireCandidate, asyncHandler(dataProtectionController.exportMine));
router.get('/me/data-requests', authenticate, requireCandidate, asyncHandler(dataProtectionController.listMine));
router.post('/me/data-requests', authenticate, requireCandidate, asyncHandler(dataProtectionController.requestErasure));
// The candidate's own offer letter, once issued (documentController).
router.get('/me/offers/:offerId/letter', authenticate, requireCandidate, documentController.candidateOfferLetter);
router.get('/me/interviews/:id/calendar.ics', authenticate, requireCandidate, asyncHandler(candidateInterviewController.calendarFile));
router.get('/me/notifications', authenticate, requireCandidate, asyncHandler(notificationController.listMine));
// Whether notices are also emailed - signed in, or from the emailed link
// (no sign-in: the signed token is the proof).
router.get('/me/email-preferences', authenticate, requireCandidate, asyncHandler(emailPreferenceController.mine));
router.put('/me/email-preferences', authenticate, requireCandidate, asyncHandler(emailPreferenceController.updateMine));
router.get('/email-preferences/:token', asyncHandler(emailPreferenceController.byToken));
router.put('/email-preferences/:token', asyncHandler(emailPreferenceController.updateByToken));
router.post('/email-preferences/:token/unsubscribe', asyncHandler(emailPreferenceController.oneClickUnsubscribe));
router.patch('/me/notifications/:id/read', authenticate, requireCandidate, asyncHandler(notificationController.markRead));
router.post('/me/parse-cv', authenticate, requireCandidate, uploadMemory.single('cv'), asyncHandler(cvParseController.parseCv));

module.exports = router;
