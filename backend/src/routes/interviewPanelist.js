const express = require('express');
const controller = require('../controllers/interviewPanelistController');
const { panelLimiters, panelCodeLimiters } = require('../middleware/rateLimit');

const router = express.Router();

// Public - an interview panelist's private link (interviewPanelistController.js),
// rate limited like the shortlisting committee's.
router.use('/:token', panelLimiters);
router.post('/:token/code', panelCodeLimiters, controller.sendCode);
router.post('/:token/verify', panelCodeLimiters, controller.verify);
router.post('/:token/entra', panelCodeLimiters, controller.signInWithMicrosoft);
router.delete('/:token/session', controller.signOut);
router.get('/:token', controller.view);
router.get('/:token/advert', controller.advert);
router.get('/:token/candidates/:roundId', controller.candidate);
router.put('/:token/candidates/:roundId/marks', controller.saveMarks);
router.post('/:token/candidates/:roundId/submit', controller.submit);
router.post('/:token/candidates/:roundId/conflict', controller.declareConflict);
router.put('/:token/candidates/:roundId/revise', controller.revise);
router.post('/:token/candidates/:roundId/confirm', controller.confirm);
router.get('/:token/files/:filename/preview', controller.filePreview);
router.get('/:token/files/:filename', controller.file);

module.exports = router;
