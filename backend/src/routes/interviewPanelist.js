const express = require('express');
const { casing } = require('../utils/textCase');
const controller = require('../controllers/interviewPanelistController');
const { panelLimiters, panelCodeLimiters } = require('../middleware/rateLimit');
const { uploadSupportingDocument } = require('../middleware/upload');

const router = express.Router();

// Public - an interview panelist's private link (interviewPanelistController.js),
// rate limited like the shortlisting committee's.
router.use('/:token', panelLimiters);
router.post('/:token/code', panelCodeLimiters, controller.sendCode);
router.post('/:token/verify', panelCodeLimiters, controller.verify);
router.post('/:token/entra', panelCodeLimiters, controller.signInWithMicrosoft);
router.delete('/:token/session', controller.signOut);
router.get('/:token', controller.view);
// Once closed: the member signs the report (17 Dec 2026).
router.post('/:token/report/sign', controller.signReport);
// Handing over their place (17 Dec 2026).
router.get('/:token/handover', controller.handover);
router.post('/:token/handover', casing({ name: 'name', title: 'title' }), controller.requestHandover);
router.delete('/:token/handover', controller.withdrawHandover);
router.get('/:token/advert', controller.advert);
router.get('/:token/candidates/:roundId', controller.candidate);
// Panelists score on paper (31 Dec 2026): the secretary enters each panelist's
// marks with the signed sheets, and each panelist confirms theirs or says what is wrong.
router.put('/:token/candidates/:roundId/marks', controller.scoredOnPaper);
router.post('/:token/candidates/:roundId/submit', controller.scoredOnPaper);
router.post('/:token/candidates/:roundId/conflict', controller.scoredOnPaper);
router.put('/:token/candidates/:roundId/revise', controller.scoredOnPaper);
router.put('/:token/candidates/:roundId/panelists/:panelistId/marks', uploadSupportingDocument.single('sheet'), controller.enterMarks);
router.post('/:token/marks/confirm', controller.confirmMarks);
router.post('/:token/marks/query', controller.queryMarks);
// The secretary enters the marks of the final interview's other assessments, with the signed sheet (15 Dec 2026).
router.put('/:token/candidates/:roundId/assessments/:assessmentId', uploadSupportingDocument.single('sheet'), controller.enterMark);
// The chair or the secretary closes the panel once every candidate is scored (UAT, 14 Dec 2026).
router.post('/:token/close', controller.close);
// Before scoring (UAT, 14 Dec 2026): the secretary edits and locks the score sheet, the chair opens scoring.
router.patch('/:token/sheet', controller.updateSheet);
router.post('/:token/sheet/lock', controller.lockSheet);
router.delete('/:token/sheet/lock', controller.lockSheet);
router.post('/:token/open', controller.openScoring);
router.get('/:token/files/:filename/preview', controller.filePreview);
router.get('/:token/files/:filename', controller.file);

module.exports = router;
