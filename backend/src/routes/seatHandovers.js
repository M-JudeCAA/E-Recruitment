const express = require('express');
const controller = require('../controllers/seatHandoverController');
const { authenticate, requireStaffRole } = require('../middleware/auth');
const { guardVacancy, vacancyFrom } = require('../middleware/applicantConflict');
const { casing } = require('../utils/textCase');

const router = express.Router();

// Handing over a seat on a committee, interview panel or a stage's
// assessors (seatHandoverController.js, 17 Dec 2026). Asked by a Senior HR
// Officer+ (who runs the panels); approved by a Principal HR Officer+,
// checked in the controller (own role or delegation).
const write = [authenticate, requireStaffRole('Senior_HR_Officer')];

router.post('/', ...write, guardVacancy(vacancyFrom.seat()), casing({ name: 'name', title: 'title' }), controller.create);
router.patch('/:id/approve', ...write, guardVacancy(vacancyFrom.seatHandover('id')), controller.approve);
router.patch('/:id/reject', ...write, guardVacancy(vacancyFrom.seatHandover('id')), controller.reject);
router.delete('/:id', ...write, guardVacancy(vacancyFrom.seatHandover('id')), controller.withdraw);

module.exports = router;
