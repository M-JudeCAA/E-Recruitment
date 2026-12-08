const express = require('express');
const controller = require('../controllers/adminAuditController');
const { authenticate, requireSystemAdminOrAuditor } = require('../middleware/auth');

// The audit log - who did what, when and from where. System administrators
// only.
const router = express.Router();

// System administrators, and Audit & QA (read-only).
router.get('/meta', authenticate, requireSystemAdminOrAuditor(), controller.meta);
router.get('/:kind/export', authenticate, requireSystemAdminOrAuditor(), controller.exportCsv);
router.get('/:kind', authenticate, requireSystemAdminOrAuditor(), controller.list);

module.exports = router;
