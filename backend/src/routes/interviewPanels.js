const express = require('express');
const excoDecisions = require('../services/excoDecisionService');
const controller = require('../controllers/interviewPanelController');
const { authenticate, requireStaffRole } = require('../middleware/auth');
const { guardVacancy, vacancyFrom } = require('../middleware/applicantConflict');
const { uploadSupportingDocument } = require('../middleware/upload');
const { casing } = require('../utils/textCase');

const router = express.Router();

// HR's side of a vacancy's interview panel (interviewPanelController.js).
// Read by any HR tier; running it is Senior HR Officer+, the tier that
// schedules interviews; the assessment marks (when the secretary can't)
// and EXCO's signed report are recorded by any HR Officer, as interview results and the EXCO shortlist
// were. The DHRA (a Director) approves the panel.
const read = [authenticate, requireStaffRole('HR_Officer')];
const write = [authenticate, requireStaffRole('Senior_HR_Officer')];
const record = [authenticate, requireStaffRole('HR_Officer')];
const dhra = [authenticate, requireStaffRole('Director')];
// The nominations waiting for the DHRA: Managers see them too, view-only.
const dhraView = [authenticate, requireStaffRole('Manager')];
const vacancy = guardVacancy(vacancyFrom.param('vacancyId'));

router.get('/nominations/pending', ...dhraView, controller.pendingNominations);
router.post('/vacancies/:vacancyId/nomination/submit', ...write, vacancy, controller.submitNomination);
router.post('/vacancies/:vacancyId/nomination/approve', ...dhra, vacancy, controller.approveNomination);
router.post('/vacancies/:vacancyId/nomination/return', ...dhra, vacancy, controller.returnNomination);

router.get('/vacancies/:vacancyId', ...read, vacancy, controller.get);
router.post('/vacancies/:vacancyId', ...write, vacancy, controller.create);
router.patch('/vacancies/:vacancyId', ...write, vacancy, controller.update);
router.post('/vacancies/:vacancyId/panelists', ...write, vacancy, casing({ name: 'name', title: 'title' }), controller.addPanelist);
router.patch('/vacancies/:vacancyId/panelists/:panelistId', ...write, vacancy, casing({ name: 'name', title: 'title' }), controller.updatePanelist);
router.delete('/vacancies/:vacancyId/panelists/:panelistId', ...write, vacancy, controller.removePanelist);
router.post('/vacancies/:vacancyId/panelists/:panelistId/link', ...write, vacancy, controller.reissueLink);
// The secretary locks the score sheet on their link; HR can too (UAT, 14 Dec 2026).
router.post('/vacancies/:vacancyId/sheet/lock', ...write, vacancy, controller.lockSheet);
router.delete('/vacancies/:vacancyId/sheet/lock', ...write, vacancy, controller.lockSheet);
router.post('/vacancies/:vacancyId/open', ...write, vacancy, controller.openScoring);
router.put('/vacancies/:vacancyId/rounds/:roundId/assessments/:assessmentId', ...record, vacancy, uploadSupportingDocument.single('sheet'), controller.recordAssessment);
// HR enters a panelist's oral interview marks from the signed sheets when the secretary can't (31 Dec 2026).
router.put('/vacancies/:vacancyId/rounds/:roundId/panelists/:panelistId/marks', ...record, vacancy, uploadSupportingDocument.single('sheet'), controller.recordPanelistMarks);
router.post('/vacancies/:vacancyId/close', ...write, vacancy, controller.close);
// EXCO's decision on the interview report (approve, with changes, or reject).
router.post('/vacancies/:vacancyId/exco-decision', ...record, vacancy, ...excoDecisions.uploads, controller.decideExco);
// The earlier address - an approval.
router.post('/vacancies/:vacancyId/exco-approval', ...record, vacancy, ...excoDecisions.uploads, controller.decideExco);

module.exports = router;
