const express = require('express');
const controller = require('../controllers/stagePanelController');
const { panelLimiters, panelCodeLimiters } = require('../middleware/rateLimit');

const router = express.Router();

// Public - a cut-off stage assessor's private link (stagePanelController.js,
// 15 Dec 2026), rate limited like the committee's and the interview panel's.
router.use('/:token', panelLimiters);
router.post('/:token/code', panelCodeLimiters, controller.sendCode);
router.post('/:token/verify', panelCodeLimiters, controller.verify);
router.post('/:token/entra', panelCodeLimiters, controller.signInWithMicrosoft);
router.delete('/:token/session', controller.signOut);
router.get('/:token', controller.view);
// Once closed: the member signs the report (17 Dec 2026).
router.post('/:token/report/sign', controller.signReport);
router.put('/:token/candidates/:applicationId', controller.saveMark);

module.exports = router;
