const express = require('express');
const { casing } = require('../utils/textCase');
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
// Once closed: the member signs the report (17 Dec 2026).
router.post('/:token/report/sign', controller.signReport);
// Handing over their place (17 Dec 2026).
router.get('/:token/handover', controller.handover);
router.post('/:token/handover', casing({ name: 'name', title: 'title' }), controller.requestHandover);
router.delete('/:token/handover', controller.withdrawHandover);
router.get('/:token/advert', controller.advert);
router.get('/:token/scores', controller.scores);
router.put('/:token/applicants/:applicationId/revise', controller.revise);
router.get('/:token/applicants/:applicationId', controller.applicant);
router.put('/:token/applicants/:applicationId/ratings', controller.saveRatings);
router.post('/:token/applicants/:applicationId/conflict', controller.declareConflict);
router.post('/:token/submit', controller.submit);
router.put('/:token/decisions', controller.decide);
// The joint review in two phases (16 Dec 2026): the chair ends the discussion (or reopens it), then rules; a ruling can be withdrawn.
router.post('/:token/rulings/start', controller.endDiscussion);
router.delete('/:token/rulings/start', controller.reopenDiscussion);
router.post('/:token/decisions/withdraw', controller.withdrawRuling);
// The chair or the secretary closes the exercise once every dispute is settled (UAT, 14 Dec 2026).
router.post('/:token/close', controller.close);
// Before rating (UAT, 14 Dec 2026): the secretary edits and locks the sheet, the chair opens rating and starts the joint review.
router.patch('/:token/sheet', controller.updateSheet);
router.post('/:token/sheet/lock', controller.lockSheet);
router.delete('/:token/sheet/lock', controller.lockSheet);
router.post('/:token/open', controller.openRating);
router.post('/:token/moderation', controller.startModeration);
router.get('/:token/files/:filename/preview', controller.filePreview);
router.get('/:token/files/:filename', controller.file);

module.exports = router;
