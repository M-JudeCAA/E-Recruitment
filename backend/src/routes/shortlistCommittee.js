const express = require('express');
const controller = require('../controllers/shortlistCommitteeController');
const { authenticate, requireStaffRole } = require('../middleware/auth');
const { guardVacancy, vacancyFrom } = require('../middleware/applicantConflict');
const { casing } = require('../utils/textCase');

const router = express.Router();

// HR's side of a vacancy's shortlisting committee. Read by any HR tier;
// running it is Senior HR Officer+, the same tier as "Review & shortlist
// candidates". Its result goes to the DHRA from a Principal HR Officer or
// Manager (send-to-dhra), and EXCO's decision is the only approval (15 Dec 2026).
const read = [authenticate, requireStaffRole('HR_Officer')];
const write = [authenticate, requireStaffRole('Senior_HR_Officer')];

// The nomination: HR submits it; the DHRA (a Director) approves or returns it.
const dhra = [authenticate, requireStaffRole('Director')];
// The nominations waiting for the DHRA: Managers see them too, view-only.
const dhraView = [authenticate, requireStaffRole('Manager')];
router.get('/nominations/pending', ...dhraView, controller.pendingNominations);
router.post('/vacancies/:vacancyId/nomination/submit', ...write, guardVacancy(vacancyFrom.param('vacancyId')), controller.submitNomination);
router.post('/vacancies/:vacancyId/nomination/approve', ...dhra, guardVacancy(vacancyFrom.param('vacancyId')), controller.approveNomination);
router.post('/vacancies/:vacancyId/nomination/return', ...dhra, guardVacancy(vacancyFrom.param('vacancyId')), controller.returnNomination);

router.get('/vacancies/:vacancyId', ...read, guardVacancy(vacancyFrom.param('vacancyId')), controller.get);
router.post('/vacancies/:vacancyId', ...write, guardVacancy(vacancyFrom.param('vacancyId')), controller.create);
router.patch('/vacancies/:vacancyId', ...write, guardVacancy(vacancyFrom.param('vacancyId')), controller.update);
router.post('/vacancies/:vacancyId/members', ...write, guardVacancy(vacancyFrom.param('vacancyId')), casing({ name: 'name' }), controller.addMember);
router.patch('/vacancies/:vacancyId/members/:memberId', ...write, guardVacancy(vacancyFrom.param('vacancyId')), casing({ name: 'name' }), controller.updateMember);
router.delete('/vacancies/:vacancyId/members/:memberId', ...write, guardVacancy(vacancyFrom.param('vacancyId')), controller.removeMember);
router.post('/vacancies/:vacancyId/members/:memberId/link', ...write, guardVacancy(vacancyFrom.param('vacancyId')), controller.reissueLink);
// The secretary locks the sheet on their link; HR can too (UAT, 14 Dec 2026).
router.post('/vacancies/:vacancyId/sheet/lock', ...write, guardVacancy(vacancyFrom.param('vacancyId')), controller.lockSheet);
router.delete('/vacancies/:vacancyId/sheet/lock', ...write, guardVacancy(vacancyFrom.param('vacancyId')), controller.lockSheet);
router.post('/vacancies/:vacancyId/open', ...write, guardVacancy(vacancyFrom.param('vacancyId')), controller.openRating);
router.post('/vacancies/:vacancyId/assignments', ...write, guardVacancy(vacancyFrom.param('vacancyId')), controller.addAssignment);
router.put('/vacancies/:vacancyId/acting-chairs', ...write, guardVacancy(vacancyFrom.param('vacancyId')), controller.setActingChair);
router.post('/vacancies/:vacancyId/moderation', ...write, guardVacancy(vacancyFrom.param('vacancyId')), controller.startModeration);
router.post('/vacancies/:vacancyId/close', ...write, guardVacancy(vacancyFrom.param('vacancyId')), controller.close);
router.post('/vacancies/:vacancyId/send-to-dhra', authenticate, requireStaffRole('Principal_HR_Officer'), guardVacancy(vacancyFrom.param('vacancyId')), controller.sendToDhra);

module.exports = router;
