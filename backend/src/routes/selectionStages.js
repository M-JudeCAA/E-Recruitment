const express = require('express');
const excoDecisions = require('../services/excoDecisionService');
const controller = require('../controllers/selectionStageController');
const { authenticate, requireStaffRole } = require('../middleware/auth');
const { guardVacancy, vacancyFrom } = require('../middleware/applicantConflict');
const { uploadSupportingDocument } = require('../middleware/upload');
const { casing } = require('../utils/textCase');

const router = express.Router();

// Cut-off stages, HR's side (selectionStageController.js, 15 Dec 2026).
// Read by any HR tier; set up, invited and closed by a Senior HR Officer+
// (the tier that runs the interview panel); results and EXCO's decision
// recorded by any HR Officer, as interview results and EXCO's other
// decisions are.
const read = [authenticate, requireStaffRole('HR_Officer')];
const write = [authenticate, requireStaffRole('Senior_HR_Officer')];
const record = [authenticate, requireStaffRole('HR_Officer')];
const vacancy = guardVacancy(vacancyFrom.param('vacancyId'));
const stage = guardVacancy(vacancyFrom.selectionStage('stageId'));

router.get('/vacancies/:vacancyId', ...read, vacancy, controller.list);
router.post('/vacancies/:vacancyId', ...write, vacancy, controller.create);
router.patch('/:stageId', ...write, stage, controller.update);
router.delete('/:stageId', ...write, stage, controller.remove);
router.post('/:stageId/assessors', ...write, stage, casing({ name: 'name' }), controller.addAssessor);
router.delete('/:stageId/assessors/:assessorId', ...write, stage, controller.removeAssessor);
router.post('/:stageId/assessors/:assessorId/link', ...write, stage, controller.reissueLink);
router.post('/:stageId/invite', ...write, stage, controller.invite);
router.put('/:stageId/results/:applicationId', ...record, stage, uploadSupportingDocument.single('sheet'), controller.recordResult);
router.post('/:stageId/close', ...write, stage, controller.close);
router.put('/:stageId/report', ...record, stage, uploadSupportingDocument.single('document'), controller.attachReport);
router.post('/:stageId/exco-decision', ...record, stage, ...excoDecisions.uploads, controller.decideExco);

module.exports = router;
