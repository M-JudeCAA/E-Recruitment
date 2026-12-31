const staffModel = require('../models/staffModel');
const delegationModel = require('../models/delegationModel');
const { ROLE_RANK } = require('../middleware/auth');

// Returns the role name exactly one rank below the given role, or null
// if none exists (HR Officer has no tier below it - the lowest rank has
// nobody to delegate to, which is exactly why this feature is SHRO+ only).
function tierBelow(role) {
  const targetRank = ROLE_RANK[role] - 1;
  return Object.keys(ROLE_RANK).find((r) => ROLE_RANK[r] === targetRank) || null;
}

// Who each tier may delegate to (the director's remarks, 31 Dec 2026): a
// Director down to a Principal HR Officer, a Manager down to a Senior HR
// Officer; the others, as before, only the tier just below. Highest first.
const LOWEST_DELEGATE = { Director: 'Principal_HR_Officer', Manager: 'Senior_HR_Officer' };
function delegateRoles(role) {
  const below = tierBelow(role);
  if (!below) return [];
  const floor = ROLE_RANK[LOWEST_DELEGATE[role] || below];
  return Object.keys(ROLE_RANK)
    .filter((r) => ROLE_RANK[r] < ROLE_RANK[role] && ROLE_RANK[r] >= floor)
    .sort((a, b) => ROLE_RANK[b] - ROLE_RANK[a]);
}
const roleWords = (r) => r.replace(/_/g, ' ');

// Self-service delegation: a staff member delegates their OWN authority
// to a subordinate exactly one tier below them (e.g. a Senior HR
// Officer delegating to an HR Officer) - there is no separate
// authorizer, since it's their own authority being delegated, not
// someone else's. delegatorId is therefore never taken from the
// request - it is always the caller.
async function create(req, res) {
  const { delegateId, startDate, endDate, reason } = req.body;

  const allowedRoles = delegateRoles(req.user.role);
  if (!allowedRoles.length) {
    return res.status(422).json({
      error: `${req.user.role.replace(/_/g, ' ')} has no tier below it - there is nobody to delegate to`
    });
  }

  const delegate = await staffModel.findById(Number(delegateId));
  if (!delegate || !delegate.active) return res.status(400).json({ error: 'Delegate must be an active staff account' });
  if (!allowedRoles.includes(delegate.role)) {
    return res.status(400).json({
      error: `Delegate must be a ${allowedRoles.map(roleWords).join(' or ')}`
    });
  }

  if (!reason || !reason.trim()) return res.status(400).json({ error: 'A reason is required' });

  const start = new Date(startDate);
  const end = new Date(endDate);
  if (isNaN(start.getTime()) || isNaN(end.getTime()) || end <= start) {
    return res.status(400).json({ error: 'End date must be a valid date after the start date' });
  }

  const delegation = await delegationModel.create({
    delegatorId: req.user.id, delegateId: delegate.id,
    startDate: start, endDate: end, reason: reason.trim(),
    authorizedById: req.user.id
  });
  res.status(201).json(delegation);
}

// Principal HR Officer+ gets the full cross-team history (oversight);
// everyone else (Senior HR Officer, who can also reach this feature)
// only sees delegations they made themselves.
async function list(req, res) {
  // Audit & QA sees the full history too (read-only).
  const isOversight = Boolean(req.user.isAuditor) || (ROLE_RANK[req.user.role] || 0) >= ROLE_RANK.Principal_HR_Officer;
  const delegations = isOversight
    ? await delegationModel.findAll()
    : await delegationModel.findAllByDelegator(req.user.id);
  res.json(delegations);
}

module.exports = { create, list, tierBelow, delegateRoles };
