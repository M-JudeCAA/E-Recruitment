const express = require('express');
const controller = require('../controllers/shortlistPanelController');

const { panelLimiters, panelCodeLimiters } = require('../middleware/rateLimit');

const router = express.Router();

// Public - a shortlisting committee member's private link (see
// shortlistPanelController.js). Rate limited, see middleware/rateLimit.js.
router.use('/:token', panelLimiters);
// The two-step sign-in (committeeVerificationService); everything else
// needs the session it opens.
router.post('/:token/code', panelCodeLimiters, controller.sendCode);
router.post('/:token/verify', panelCodeLimiters, controller.verify);
router.post('/:token/entra', panelCodeLimiters, controller.signInWithMicrosoft);
router.delete('/:token/session', controller.signOut);
router.get('/:token', controller.view);
router.get('/:token/advert', controller.advert);
router.get('/:token/scores', controller.scores);
router.put('/:token/applicants/:applicationId/revise', controller.revise);
router.get('/:token/applicants/:applicationId', controller.applicant);
router.put('/:token/applicants/:applicationId/ratings', controller.saveRatings);
router.post('/:token/applicants/:applicationId/conflict', controller.declareConflict);
router.post('/:token/submit', controller.submit);
router.put('/:token/decisions', controller.decide);
router.get('/:token/files/:filename/preview', controller.filePreview);
router.get('/:token/files/:filename', controller.file);

module.exports = router;
