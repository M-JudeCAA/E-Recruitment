const conflictOfInterest = require('../services/conflictOfInterestService');
const prisma = require('../config/db');
const offerModel = require('../models/offerModel');
const slaModel = require('../models/slaModel');
const vacancyModel = require('../models/vacancyModel');
const workflow = require('../services/workflowService');
const offerService = require('../services/offerService');
const hiringManagers = require('../services/hiringManagerService');
const audit = require('../services/auditService');
const approvalNotices = require('../services/approvalNotificationService');
const requesterNotices = require('../services/requesterNoticeService');
const { notifyCandidate } = require('../services/candidateNotificationService');
const poolRegrets = require('../services/poolRegretService');
const heldRegrets = require('../services/heldRegretService');
const { notify, notifyAllWithRole } = require('../services/notificationService');
const { broadcastDashboardEvent } = require('../realtime/dashboardSocket');
const { toPublicVacancy } = require('../utils/publicVacancy');
const { sendError } = require('../utils/errorResponse');
const { hasRankOrDelegation } = require('../middleware/auth');
const { formatWhen, formatDay, escapeHtml } = require('../utils/interviewFormat');
const { fileUrl } = require('../middleware/upload');
const { removeUploads } = require('../utils/uploadFiles');

// Offer management - see offerService.js for the lifecycle. Everything
// here is downstream of an approved merit list (meritListController).

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

function parseId(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function describeVacancy(vacancy) {
  return vacancy ? `${vacancy.jobRef} (${vacancy.title})` : 'a vacancy';
}

// Notifications are a side effect of an action that has already committed -
// a failure here must never turn it into a 500.
async function safely(label, fn) {
  try {
    await fn();
  } catch (err) {
    console.error(`Failed to send ${label}:`, err);
  }
}

// An offer moving on: a recommended one goes to the Managers to check, a
// checked one to the Directors to approve - never to whoever recommended or
// checked it. By email and in-app.
async function askForApproval(offerId, req, how, stage = 'check') {
  const offer = await prisma.offer.findUnique({
    where: { id: offerId },
    select: { recommendedById: true, checkedById: true, application: { select: { vacancyId: true, candidate: { select: { fullName: true } }, vacancy: { select: { jobRef: true, title: true } } } } }
  });
  if (!offer) return;
  await approvalNotices.notifyApprovers(stage === 'check' ? 'offerCheck' : 'offer', {
    taskId: offerId,
    vacancyId: offer.application.vacancyId,
    excludeIds: [offer.recommendedById, offer.checkedById, req.user.id],
    message: `${req.user.name || 'HR'} ${how} an offer to ${offer.application.candidate?.fullName || 'a candidate'} for ${describeVacancy(offer.application.vacancy)} `
      + (stage === 'check' ? 'for you to check and forward for approval.' : 'for your approval.')
  });
}

// GET /api/applications/:id/offer-draft - what the offer form starts from.
async function draft(req, res) {
  const applicationId = parseId(req.params.id);
  if (!applicationId) return res.status(400).json({ error: 'Invalid application id' });
  try {
    res.json(await offerService.draftContext(applicationId));
  } catch (err) {
    sendError(res, err);
  }
}

// POST /api/applications/:id/recommend-offer - no longer: since 31 Dec 2026
// offers are made outside the system and recorded (recordOffer). Offers
// recommended before can still be revised, checked, approved and answered
// here.
async function recommend(req, res) {
  const applicationId = parseId(req.params.id);
  if (!applicationId) return res.status(400).json({ error: 'Invalid application id' });
  return res.status(409).json({
    error: 'Offers are now made outside the system. Record the offer once it is made, and the candidate\'s answer once you have it.',
    code: 'OFFERS_RECORDED_OUTSIDE'
  });
}

// PATCH /api/applications/offers/:offerId - revise the terms of an offer
// that hasn't been issued yet; a Returned offer goes back for approval.
async function revise(req, res) {
  const offerId = parseId(req.params.offerId);
  if (!offerId) return res.status(400).json({ error: 'Invalid offer id' });
  let result;
  try {
    result = await offerService.revise(offerId, req.body, req.user.id);
  } catch (err) {
    return sendError(res, err);
  }
  await audit.record({
    entityType: 'Offer', entityId: offerId, action: result.previousStatus === 'Returned' ? 'Offer revised and resubmitted' : 'Offer terms revised',
    actor: audit.actorFrom(req), before: result.before, after: result.offer, fields: [...offerService.TERM_FIELDS, 'status']
  });
  // A fresh submission restarts the approval clock.
  await slaModel.resolveEscalations('OfferApproval', offerId);
  // Revised terms go back to be checked, whether or not it was returned.
  if (result.previousStatus === 'Returned' || result.before.checkedAt) await askForApproval(offerId, req, 'revised and resubmitted');
  broadcastDashboardEvent('OfferPendingApproval', { offerId });
  res.json(result.offer);
}

// Manager/Director Approvals Center - every offer awaiting approval.
async function listPendingApproval(req, res) {
  const { page, limit } = req.query;
  const take = Math.min(Number(limit) || DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
  const pageNum = Math.max(Number(page) || 1, 1);
  const excludeVacancyIds = await conflictOfInterest.conflictedVacancyIds(req);
  const [data, total] = await Promise.all([
    offerModel.findManyPendingApproval({ skip: (pageNum - 1) * take, take, excludeVacancyIds }),
    offerModel.countPendingApproval(excludeVacancyIds)
  ]);
  res.json({ data, total, page: pageNum, limit: take });
}

const LIST_STATUSES = ['Recommended', 'Returned', 'Approved', 'Accepted', 'Declined', 'Expired', 'Withdrawn'];

// GET /api/applications/offers - the cross-vacancy offer tracker.
async function list(req, res) {
  const { status, vacancyId, expiringSoon, page, limit } = req.query;
  if (status && !LIST_STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status filter' });
  if (vacancyId !== undefined && !parseId(vacancyId)) return res.status(400).json({ error: 'Invalid vacancyId filter' });
  const take = Math.min(Number(limit) || DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
  const pageNum = Math.max(Number(page) || 1, 1);
  const excludeVacancyIds = await conflictOfInterest.conflictedVacancyIds(req);
  if (vacancyId && excludeVacancyIds.includes(Number(vacancyId))) {
    const err = new conflictOfInterest.ApplicantConflictError();
    return res.status(err.status).json({ error: err.message, code: err.code });
  }
  const result = await offerService.list({
    status: status || undefined, vacancyId: vacancyId ? Number(vacancyId) : undefined,
    expiringSoon: expiringSoon === 'true', skip: (pageNum - 1) * take, take, excludeVacancyIds
  });
  res.json({ ...result, page: pageNum, limit: take });
}

// PATCH /api/applications/offers/:offerId/check - a Manager+ (never the
// recommender) checks a recommended offer and forwards it to the Directors.
async function check(req, res) {
  const offerId = parseId(req.params.offerId);
  if (!offerId) return res.status(400).json({ error: 'Invalid offer id' });
  const existing = await offerModel.findById(offerId);
  if (!existing) return res.status(404).json({ error: 'Offer not found' });
  if (existing.status !== 'Recommended') {
    return res.status(422).json({ error: `An offer at status "${existing.status}" cannot be checked` });
  }
  try {
    workflow.assertNotSelfApprovedOffer(existing, workflow.actingIds(req));
  } catch (err) {
    return sendError(res, err, 422);
  }
  const seenValue = req.body?.expectedRecommendedDate;
  const seen = seenValue ? new Date(seenValue) : null;
  if (seen && Number.isNaN(seen.getTime())) return res.status(400).json({ error: 'expectedRecommendedDate must be a date' });
  try {
    await offerService.check(existing, req.user.id, new Date(), seen);
  } catch (err) {
    return sendError(res, err);
  }
  const offer = await offerModel.findById(offerId);
  await audit.record({
    entityType: 'Offer', entityId: offerId, action: 'Offer checked and forwarded for approval', actor: audit.actorFrom(req),
    before: existing, after: offer, fields: ['checkedAt']
  });
  await askForApproval(offerId, req, 'checked and forwarded', 'approve');
  await requesterNotices.offerChecked(offer, req, await candidateName(offer.application.candidateId).catch(() => null));
  broadcastDashboardEvent('OfferPendingApproval', { offerId });
  res.json(offer);
}

// PATCH /api/applications/offers/:offerId/approve - a Director, once a
// Manager has checked it; never the recommender or the checker. Issues the
// offer to the candidate with its response deadline.
async function approve(req, res) {
  const offerId = parseId(req.params.offerId);
  if (!offerId) return res.status(400).json({ error: 'Invalid offer id' });
  const existing = await offerModel.findById(offerId);
  if (!existing) return res.status(404).json({ error: 'Offer not found' });
  if (existing.status !== 'Recommended') {
    return res.status(422).json({ error: `An offer at status "${existing.status}" cannot be approved` });
  }
  try {
    workflow.assertNotSelfApprovedOffer(existing, workflow.actingIds(req));
    workflow.assertNotCheckerApprovingOffer(existing, workflow.actingIds(req));
  } catch (err) {
    return sendError(res, err, 422);
  }

  // The terms the approver reviewed (the offer's recommendedDate as they saw it).
  const seenValue = req.body?.expectedRecommendedDate;
  const seen = seenValue ? new Date(seenValue) : null;
  if (seen && Number.isNaN(seen.getTime())) return res.status(400).json({ error: 'expectedRecommendedDate must be a date' });

  let deadline;
  try {
    deadline = await offerService.approve(existing, req.user.id, new Date(), seen);
  } catch (err) {
    return sendError(res, err);
  }
  const offer = await offerModel.findById(offerId);
  await audit.record({
    entityType: 'Offer', entityId: offerId, action: 'Offer approved and issued', actor: audit.actorFrom(req),
    before: existing, after: offer, fields: ['status', 'responseDeadline']
  });
  await slaModel.resolveEscalations('OfferApproval', offerId);
  // Approved is the moment the candidate can act, so the moment they're told.
  await safely(`offer notice for offer ${offerId}`, () => notifyCandidate(
    offer.application.candidateId, 'OfferReceived',
    `Congratulations! You have been offered the position of "${offer.application.vacancy.title}"`
    + (offerService.describeSalary(offer) ? ` at ${offerService.describeSalary(offer)}` : '')
    + `. Please log in to review the terms and accept or decline by ${formatWhen(deadline)}.`
  ));
  const name = await candidateName(offer.application.candidateId).catch(() => null);
  await safely(`hiring manager update for offer ${offerId}`, () => hiringManagers.notify(offer.application.vacancy, 'offerMade', { candidateName: name }));
  await requesterNotices.offerApproved(offer, req, name);
  broadcastDashboardEvent('OfferApproved', { offerId });
  res.json(offer);
}

// PATCH /api/applications/offers/:offerId/return - the checking Manager or
// the approving Director sends an offer back to its recommender with what
// needs to change.
async function returnForRevision(req, res) {
  const offerId = parseId(req.params.offerId);
  if (!offerId) return res.status(400).json({ error: 'Invalid offer id' });
  const existing = await offerModel.findById(offerId);
  if (!existing) return res.status(404).json({ error: 'Offer not found' });
  let reason;
  try {
    reason = await offerService.returnForRevision(offerId, req.body?.reason, req.user.id);
  } catch (err) {
    return sendError(res, err);
  }
  await audit.record({
    entityType: 'Offer', entityId: offerId, action: 'Offer returned for revision', actor: audit.actorFrom(req),
    before: existing, after: { status: 'Returned' }, fields: ['status'], comment: reason
  });
  await slaModel.resolveEscalations('OfferApproval', offerId);
  if (existing.recommendedById) {
    await safely(`OfferReturned notification for offer ${offerId}`, () => notify(existing.recommendedById, 'OfferReturned', offerId,
      `The offer for application #${existing.applicationId} on ${describeVacancy(existing.application.vacancy)} was returned for revision: `
      + `${escapeHtml(reason)}`));
  }
  broadcastDashboardEvent('OfferReturned', { offerId });
  res.json(await offerModel.findById(offerId));
}

// Accept/decline are the owning candidate's actions on an issued offer.
async function loadOwnIssuedOffer(req, res, verb) {
  const offerId = parseId(req.params.offerId);
  if (!offerId) { res.status(400).json({ error: 'Invalid offer id' }); return null; }
  const existing = await offerModel.findById(offerId);
  if (!existing) { res.status(404).json({ error: 'Offer not found' }); return null; }
  if (existing.application.candidateId !== req.user.id) { res.status(403).json({ error: 'This is not your offer' }); return null; }
  if (existing.recordedOutside) {
    res.status(409).json({ error: 'This offer was made to you outside the system - please answer it as the offer letter says.', code: 'OFFER_OUTSIDE_SYSTEM' });
    return null;
  }
  if (existing.status !== 'Approved') {
    res.status(422).json({ error: `An offer at status "${existing.status}" cannot be ${verb}` });
    return null;
  }
  // The expiry job may not have run yet - a lapsed offer is closed either way.
  if (existing.responseDeadline && existing.responseDeadline <= new Date()) {
    res.status(409).json({ error: `The deadline to respond to this offer passed on ${formatWhen(existing.responseDeadline)}. Please contact HR.` });
    return null;
  }
  return existing;
}

async function candidateName(candidateId) {
  return (await prisma.candidate.findUnique({ where: { id: candidateId }, select: { fullName: true } }))?.fullName || 'the candidate';
}

// The hiring manager hears when an issued offer isn't taken up, and who
// moves up from the reserve list.
async function notifyHiringManagerOfRelease(offer, outcome, promoted) {
  await safely(`hiring manager update for offer ${offer.id}`, async () => {
    const promotedName = promoted ? await candidateName(promoted.candidateId) : null;
    await hiringManagers.notify(offer.application.vacancy, 'offerNotTaken', {
      candidateName: await candidateName(offer.application.candidateId), outcome, promotedName
    });
  });
}

async function accept(req, res) {
  const existing = await loadOwnIssuedOffer(req, res, 'accepted');
  if (!existing) return;
  const offerId = existing.id;

  const result = await workflow.acceptOfferTransactionally(offerId, existing.application.vacancyId);
  if (result.conflict) {
    return res.status(409).json({ error: 'This offer was already updated - please refresh and try again' });
  }
  if (result.full) {
    // The candidate is told to contact HR - make sure HR already knows.
    await safely('VacancyFilledWithOpenOffers notification', () => notifyAllWithRole('Principal_HR_Officer', 'VacancyFilledWithOpenOffers', offerId,
      `A candidate tried to accept their offer for ${describeVacancy(existing.application.vacancy)} (application #${existing.applicationId}), `
      + 'but every position is already filled, so the acceptance was refused. Withdraw the offer, or raise the number of positions if another hire is wanted.'));
    return res.status(409).json({ error: 'All positions for this vacancy have already been filled, so this offer can no longer be accepted. Please contact HR.' });
  }
  const offer = result.offer;
  await audit.record({
    entityType: 'Offer', entityId: offerId, action: 'Offer accepted by the candidate', actor: audit.actorFrom(req),
    before: existing, after: offer, fields: ['status']
  });
  await afterAccepted(existing, offer);
  // The candidate is the caller - candidate-safe shapes only.
  res.json({
    ...offerService.toCandidateOffer(offer),
    application: { id: offer.application.id, vacancy: toPublicVacancy(offer.application.vacancy) }
  });
}

// What follows an acceptance, however it came in (the candidate, or HR
// recording one made outside): the hire snapshot, other open offers flagged
// when the vacancy is now filled, the pool and held regrets thanked, HR and
// the hiring manager told.
async function afterAccepted(existing, offer) {
  const offerId = offer.id;
  await safely(`hire snapshot for offer ${offerId}`, () => workflow.captureSnapshot({
    entityType: 'HireSnapshot', entityId: offer.id, candidateId: offer.application.candidateId, performedById: offer.approvedById
  }));
  // If this acceptance filled the vacancy, any other offer still in play on
  // it can no longer be accepted - flag them to HR now.
  await safely(`open-offer check after offer ${offerId}`, async () => {
    const vacancy = await vacancyModel.findById(offer.application.vacancyId);
    if (vacancy?.status !== 'Filled') return;
    const openOffers = await offerModel.findOpenForVacancy(vacancy.id, offer.id);
    if (openOffers.length === 0) return;
    const names = openOffers
      .map((o) => `${o.application.candidate?.fullName || 'a candidate'} (application #${o.applicationId}, offer ${o.status})`)
      .join('; ');
    await notifyAllWithRole('Principal_HR_Officer', 'VacancyFilledWithOpenOffers', vacancy.id,
      `${describeVacancy(vacancy)} is now filled, but ${openOffers.length} other offer${openOffers.length === 1 ? ' is' : 's are'} still open: ${names}. `
      + 'They can no longer be accepted. Withdraw them, or raise the number of positions if more hires are wanted.');
  });
  // Filled: the job is closed. Whoever is still in the applicant pool will
  // not be interviewed, and everyone rejected along the way is still to be
  // told (heldRegretService) - all are thanked now.
  let thanked = 0;
  await safely(`thanking the pool after offer ${offerId}`, async () => {
    const vacancy = await vacancyModel.findById(offer.application.vacancyId);
    if (vacancy?.status !== 'Filled') return;
    thanked = await poolRegrets.thankPool(vacancy, 'filled');
    thanked += await heldRegrets.release(vacancy, 'filled');
  });
  // HR hear of it, so someone marks them hired - the Principal HR Officers and
  // whoever recommended the offer, never an applicant for the vacancy.
  await safely(`acceptance notice for offer ${offerId}`, async () => {
    const vacancy = await vacancyModel.findById(offer.application.vacancyId);
    const phros = await prisma.staffUser.findMany({ where: { role: 'Principal_HR_Officer', active: true }, select: { id: true } });
    const applied = new Set(await conflictOfInterest.staffIdsAppliedFor(vacancy.id));
    const recipients = [...new Set([...phros.map((s) => s.id), existing.recommendedById].filter(Boolean))].filter((id) => !applied.has(id));
    const name = await candidateName(offer.application.candidateId);
    const message = `${name} accepted the offer for ${describeVacancy(vacancy)}${offer.startDate ? `, starting ${formatDay(new Date(offer.startDate).toISOString().slice(0, 10))}` : ''}. `
      + 'Mark them as hired with the signed appointing instrument.'
      + (vacancy.status === 'Filled' ? ' Every position on the vacancy is now filled' : '')
      + (thanked ? `, and the ${thanked} unsuccessful applicant${thanked === 1 ? '' : 's'} ${thanked === 1 ? 'was' : 'were'} thanked and told ${thanked === 1 ? 'their application was' : 'their applications were'} not successful.` : vacancy.status === 'Filled' ? '.' : '');
    for (const id of recipients) await notify(id, 'OfferAccepted', offerId, message);
  });
  await safely(`hiring manager update for offer ${offerId}`, async () => {
    const vacancy = await vacancyModel.findById(offer.application.vacancyId);
    await hiringManagers.notify(vacancy, 'offerAccepted', {
      candidateName: await candidateName(offer.application.candidateId),
      startDate: offer.startDate, filled: vacancy?.status === 'Filled'
    });
  });
  broadcastDashboardEvent('OfferAccepted', { offerId });
}

async function decline(req, res) {
  const existing = await loadOwnIssuedOffer(req, res, 'declined');
  if (!existing) return;
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 1000) || null : null;

  const result = await workflow.handleOfferDeclined(existing.id, reason);
  if (result.conflict) {
    return res.status(409).json({ error: 'This offer was already updated - please refresh and try again' });
  }
  await audit.record({
    entityType: 'Offer', entityId: existing.id, action: 'Offer declined by the candidate', actor: audit.actorFrom(req),
    before: existing, after: { status: 'Declined' }, fields: ['status'], comment: reason,
    details: { promotedApplicationId: result.promoted?.id || null }
  });
  await afterDeclined(existing, reason, result.promoted);
  // result.promoted is another applicant's row - never returned to this candidate.
  res.json({ message: 'Offer declined' });
}

async function afterDeclined(existing, reason, promoted) {
  await offerService.notifyPositionReleased('OfferDeclined', existing.id, existing.application.vacancy, existing.applicationId,
    `was declined${reason ? ` (reason given: ${escapeHtml(reason)})` : ''}`, promoted);
  await notifyHiringManagerOfRelease(existing, 'declined', promoted);
  broadcastDashboardEvent('OfferDeclined', { offerId: existing.id });
}

// ---------------------------------------------------------------------------
// Offers made outside the system (31 Dec 2026, the director's remarks).
// ---------------------------------------------------------------------------
const uploaded = (req, field) => req.files?.[field]?.[0] || null;
const asDoc = (file) => (file ? { url: fileUrl(file), name: String(file.originalname || 'document').slice(0, 190) } : null);
const discardAll = (req) => removeUploads(['letter', 'acceptance'].map((f) => fileUrl(uploaded(req, f))).filter(Boolean));

// The candidate's answer to an offer made outside, as HR records it: through
// the same steps as the candidate answering in the system. Returns
// { status, body } for the response.
async function recordAnswerOn(existing, answer, acceptance, req) {
  const offerId = existing.id;
  if (answer.outcome === 'Accepted') {
    const result = await workflow.acceptOfferTransactionally(offerId, existing.application.vacancyId);
    if (result.conflict) return { status: 409, body: { error: 'This offer was already updated - please refresh and try again' } };
    if (result.full) {
      return { status: 409, body: { error: 'Every position on this vacancy is already filled, so the acceptance can\'t be recorded. Withdraw the offer, or raise the number of positions.', code: 'VACANCY_FULL' } };
    }
    await prisma.offer.update({ where: { id: offerId }, data: { decidedAt: answer.answeredOn, ...(acceptance ? { acceptanceUrl: acceptance.url, acceptanceName: acceptance.name } : {}) } });
    const offer = { ...result.offer, decidedAt: answer.answeredOn };
    await audit.record({
      entityType: 'Offer', entityId: offerId, action: 'Candidate\'s acceptance recorded (offer made outside the system)', actor: audit.actorFrom(req),
      before: existing, after: offer, fields: ['status', 'decidedAt']
    });
    await afterAccepted(existing, offer);
    return { status: 200 };
  }
  const result = await workflow.handleOfferDeclined(offerId, answer.declineReason);
  if (result.conflict) return { status: 409, body: { error: 'This offer was already updated - please refresh and try again' } };
  await prisma.offer.update({ where: { id: offerId }, data: { decidedAt: answer.answeredOn, ...(acceptance ? { acceptanceUrl: acceptance.url, acceptanceName: acceptance.name } : {}) } });
  await audit.record({
    entityType: 'Offer', entityId: offerId, action: 'Candidate\'s decline recorded (offer made outside the system)', actor: audit.actorFrom(req),
    before: existing, after: { status: 'Declined', decidedAt: answer.answeredOn }, fields: ['status', 'decidedAt'], comment: answer.declineReason,
    details: { promotedApplicationId: result.promoted?.id || null }
  });
  await afterDeclined(existing, answer.declineReason, result.promoted);
  return { status: 200, promotedApplicationId: result.promoted?.id || null };
}

// POST /api/applications/:id/offer-record (multipart: letter, acceptance?;
// offeredOn, startDate?, outcome Waiting | Accepted | Declined, answeredOn,
// declineReason) - Principal HR Officer+ records an offer made outside the
// system, for a Primary candidate on the approved merit list, and the
// candidate's answer if it is in.
async function recordOffer(req, res) {
  const applicationId = parseId(req.params.id);
  if (!applicationId) { await discardAll(req); return res.status(400).json({ error: 'Invalid application id' }); }
  const outcome = req.body?.outcome || 'Waiting';
  let answer = null;
  let offer;
  try {
    if (outcome !== 'Waiting') answer = offerService.parseAnswer(req.body, { approvedDate: offerService.parsePastDay(req.body?.offeredOn, 'The day the offer was made') });
    offer = await offerService.recordOutside(applicationId, req.body || {}, asDoc(uploaded(req, 'letter')), req.user.id);
  } catch (err) {
    await discardAll(req);
    return sendError(res, err);
  }
  await audit.record({
    entityType: 'Offer', entityId: offer.id, action: 'Offer recorded (made outside the system)', actor: audit.actorFrom(req),
    details: { applicationId, offeredOn: offer.approvedDate, letter: offer.letterName }
  });
  await audit.record({
    entityType: 'Application', entityId: applicationId, action: 'Offer recorded (made outside the system)', actor: audit.actorFrom(req),
    details: { offerId: offer.id }
  });
  const existing = await offerModel.findById(offer.id);
  const name = await candidateName(existing.application.candidateId).catch(() => null);
  await safely(`hiring manager update for offer ${offer.id}`, () => hiringManagers.notify(existing.application.vacancy, 'offerMade', { candidateName: name }));
  broadcastDashboardEvent('OfferApproved', { offerId: offer.id });
  if (answer) {
    const done = await recordAnswerOn(existing, answer, asDoc(uploaded(req, 'acceptance')), req);
    if (done.status !== 200) return res.status(done.status).json({ ...done.body, offerRecorded: true, offerId: offer.id });
  } else if (uploaded(req, 'acceptance')) {
    await removeUploads(fileUrl(uploaded(req, 'acceptance')));
  }
  res.status(201).json(await offerModel.findById(offer.id));
}

// PATCH /api/applications/offers/:offerId/answer (multipart: acceptance?;
// outcome, answeredOn, declineReason) - the candidate's answer to an offer
// made outside the system, once HR has it.
async function recordAnswer(req, res) {
  const acceptance = asDoc(uploaded(req, 'acceptance'));
  const offerId = parseId(req.params.offerId);
  const existing = offerId ? await offerModel.findById(offerId) : null;
  const refuse = async (status, body) => { if (acceptance) await removeUploads(acceptance.url); return res.status(status).json(body); };
  if (!existing) return refuse(404, { error: 'Offer not found' });
  if (!existing.recordedOutside) return refuse(409, { error: 'The candidate answers this offer in the system', code: 'OFFER_IN_SYSTEM' });
  if (existing.status !== 'Approved') return refuse(422, { error: `An offer at status "${existing.status}" has already been answered or closed` });
  let answer;
  try {
    answer = offerService.parseAnswer(req.body, existing);
  } catch (err) {
    if (acceptance) await removeUploads(acceptance.url);
    return sendError(res, err);
  }
  const done = await recordAnswerOn(existing, answer, acceptance, req);
  if (done.status !== 200) return refuse(done.status, done.body);
  res.json({ ...(await offerModel.findById(offerId)), promotedApplicationId: done.promotedApplicationId || null });
}

// PATCH /api/applications/offers/:offerId/withdraw - Principal HR Officer+
// takes back an offer that is still open. Like a decline, it releases the
// position to the next reserve (unless the vacancy is already filled). The
// candidate is only told if the offer had been issued to them.
//
// An Accepted offer - the candidate then didn't take up the post - can be
// withdrawn too, but only by a Manager+ (own role or delegation), with a
// reason, and only until they are marked hired: after that it is an
// employment matter, not a recruitment one.
const MIN_ACCEPTED_WITHDRAWAL_REASON = 10;
async function withdraw(req, res) {
  const offerId = parseId(req.params.offerId);
  if (!offerId) return res.status(400).json({ error: 'Invalid offer id' });
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 1000) : '';
  const existing = await offerModel.findById(offerId);
  if (!existing) return res.status(404).json({ error: 'Offer not found' });
  const accepted = existing.status === 'Accepted';
  if (!offerService.OPEN_STATUSES.includes(existing.status) && !accepted) {
    return res.status(422).json({ error: `An offer at status "${existing.status}" cannot be withdrawn` });
  }
  if (accepted) {
    if (!(await hasRankOrDelegation(req, 'Manager'))) {
      return res.status(403).json({ error: 'Only a Manager or Director can withdraw an offer the candidate has accepted', code: 'ACCEPTED_OFFER_NEEDS_MANAGER' });
    }
    if (await prisma.hire.findUnique({ where: { offerId }, select: { id: true } })) {
      return res.status(409).json({ error: 'This candidate has been marked hired, so the offer can no longer be withdrawn', code: 'ALREADY_HIRED' });
    }
    if (reason.length < MIN_ACCEPTED_WITHDRAWAL_REASON) {
      return res.status(400).json({ error: 'Say why an accepted offer is being withdrawn - the candidate is told' });
    }
  }

  const result = await workflow.closeOffer(offerId, [existing.status], {
    status: 'Withdrawn', decidedAt: new Date(), withdrawnById: req.user.id, withdrawalReason: reason || null
  }, accepted ? { hire: { is: null } } : {});
  if (result.conflict) {
    return res.status(409).json({ error: 'This offer was already updated - please refresh and try again' });
  }

  await audit.record({
    entityType: 'Offer', entityId: offerId, action: 'Offer withdrawn', actor: audit.actorFrom(req),
    before: existing, after: { status: 'Withdrawn' }, fields: ['status'], comment: reason || null,
    details: { previousStatus: existing.status, reason: reason || null, promotedApplicationId: result.promoted?.id || null }
  });
  await slaModel.resolveEscalations('OfferApproval', offerId);

  // The candidate knows about an issued or accepted offer, so is told.
  // One made outside the system is withdrawn outside too - HR tells them.
  if ((existing.status === 'Approved' || accepted) && existing.recordedOutside) {
    await notifyHiringManagerOfRelease(existing, accepted ? 'withdrawn after it was accepted' : 'withdrawn', result.promoted);
  } else if (existing.status === 'Approved' || accepted) {
    await safely(`OfferWithdrawn notice for offer ${offerId}`, () => notifyCandidate(existing.application.candidateId, 'OfferWithdrawn',
      `Your offer for "${existing.application.vacancy.title}" has been withdrawn.`
      + (reason ? ` Reason given: ${escapeHtml(reason)}` : '')
      + ' Please contact HR if you have any questions.'));
    await notifyHiringManagerOfRelease(existing, accepted ? 'withdrawn after it was accepted' : 'withdrawn', result.promoted);
  }
  broadcastDashboardEvent('OfferWithdrawn', { offerId });
  res.json({ ...(await offerModel.findById(offerId)), promotedApplicationId: result.promoted?.id || null });
}

module.exports = {
  draft, recommend, revise, list, listPendingApproval, check, approve, returnForRevision, accept, decline, withdraw,
  recordOffer, recordAnswer
};
