const handovers = require('../services/seatHandoverService');
const { hasRankOrDelegation } = require('../middleware/auth');
const { sendError } = require('../utils/errorResponse');

// HR's side of handing over a seat on a committee, interview panel or a
// cut-off stage's assessors (17 Dec 2026, services/seatHandoverService.js).
// A Senior HR Officer+ asks; a Principal HR Officer+ (own role or delegation)
// approves or refuses - or approves their own request at once (approveNow).

// POST / { kind, seatId, name, email, title?, externalReason?, reason, approveNow? }
async function create(req, res) {
  try {
    const canApprove = req.body?.approveNow ? await hasRankOrDelegation(req, 'Principal_HR_Officer') : false;
    if (req.body?.approveNow && !canApprove) {
      return res.status(403).json({ error: 'Only a Principal HR Officer or above can approve a handover', code: 'HANDOVER_NEEDS_PHRO' });
    }
    const result = await handovers.request(req.body?.kind, req.body?.seatId, req.body || {}, { via: 'HR', req, canApprove, approveNow: Boolean(req.body?.approveNow) });
    res.status(201).json({
      handover: result.handover,
      message: result.substitute ? `${result.substitute.name} has taken over the place.` : 'The handover has been sent for approval.'
    });
  } catch (err) {
    sendError(res, err, 400);
  }
}

async function decide(req, res, decision) {
  try {
    if (!(await hasRankOrDelegation(req, 'Principal_HR_Officer'))) {
      return res.status(403).json({ error: 'A Principal HR Officer or above approves a handover', code: 'HANDOVER_NEEDS_PHRO' });
    }
    const result = await handovers.decide(req.params.id, decision, { req, reason: req.body?.reason });
    res.json({
      handover: result.handover,
      message: decision === 'approve' ? `${result.substitute.name} has taken over the place.` : 'The handover was refused.'
    });
  } catch (err) {
    sendError(res, err, 400);
  }
}

const approve = (req, res) => decide(req, res, 'approve');
const reject = (req, res) => decide(req, res, 'reject');

// DELETE /:id - whoever asked withdraws it while it waits.
async function withdraw(req, res) {
  try {
    const result = await handovers.withdraw(req.params.id, { req });
    res.json({ handover: result.handover, message: 'The handover was withdrawn.' });
  } catch (err) {
    sendError(res, err, 400);
  }
}

module.exports = { create, approve, reject, withdraw };
