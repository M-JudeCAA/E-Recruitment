const jwt = require('jsonwebtoken');
const { externalSiteOpen, refuseClosed } = require('../config/externalSite');
const { sessionRefusal } = require('./siteStamp');

// Audit & QA accounts (StaffUser.isAuditor, UAT 8 Dec 2026) are read-only.
// Enforced here, where every staff session is checked, so no route can be
// missed: an Audit & QA session reads (READ_METHODS) whatever HR staff can
// (requireStaffRole lets it past every tier, logging what it opens) and
// changes nothing - except these, which only touch their own notices.
const READ_METHODS = ['GET', 'HEAD', 'OPTIONS'];
const AUDITOR_WRITES = [/^\/api\/notifications\/read-all$/, /^\/api\/notifications\/\d+\/read$/];
const READ_ONLY = { error: 'Your Audit & QA access is read-only - you can view everything, but not change anything.', code: 'READ_ONLY' };
const isRead = (req) => READ_METHODS.includes(req.method);
const auditorMayWrite = (req) => AUDITOR_WRITES.some((re) => re.test(String(req.originalUrl || req.url || '').split('?')[0]));

// An Audit & QA account whose access end has passed works no more.
const auditAccessEnded = (staff, now = new Date()) => Boolean(staff?.isAuditor && staff.auditAccessExpiresAt && new Date(staff.auditAccessExpiresAt) <= now);

function authenticate(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Missing token' });

  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET);
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
  // A staff session off the HR site, an employee's on the public site (middleware/siteStamp.js).
  const refused = sessionRefusal(req.site, req.user);
  if (refused) return res.status(401).json({ error: refused, code: 'WRONG_SITE' });
  // A staff change: refused outright for an Audit & QA account, whatever
  // the route (one read of the account, for staff writes only).
  if (req.user.type === 'staff' && !isRead(req) && !auditorMayWrite(req)) {
    const staffModel = require('../models/staffModel');
    return Promise.resolve(staffModel.findAuthState(req.user.id))
      .then((current) => (current?.isAuditor ? res.status(403).json(READ_ONLY) : next()))
      .catch(next);
  }
  next();
}

// Cumulative role hierarchy, matching the 5-tier RBAC model:
// HR Officer < Senior HR Officer < Principal HR Officer < Manager < Director
const ROLE_RANK = {
  HR_Officer: 1,
  Senior_HR_Officer: 2,
  Principal_HR_Officer: 3,
  Manager: 4,
  Director: 5
};

// While a delegation is active, the delegate gains the delegator's
// permissions IN ADDITION to their own - the delegator does not lose
// access, in case they remain reachable despite being on leave. This
// checks for an active delegation only when the user's own role
// wouldn't otherwise pass, to avoid an extra database query on every
// single request for staff who were never delegated to.
// The account as it is now, not as the session token remembers it: a
// deactivated account loses its open sessions at once, and a role change
// applies on the next request. Refreshes req.user's role/isSystemAdmin.
async function loadCurrentStaff(req, res) {
  const staffModel = require('../models/staffModel');
  const current = await staffModel.findAuthState(req.user.id);
  if (!current || !current.active) {
    res.status(401).json({ error: 'Your staff account is no longer active' });
    return false;
  }
  if (auditAccessEnded(current)) {
    res.status(401).json({ error: 'Your Audit & QA access has ended. Contact the system administrator if you still need it.', code: 'AUDIT_ACCESS_ENDED' });
    return false;
  }
  req.user.role = current.role;
  req.user.isSystemAdmin = current.isSystemAdmin;
  req.user.isAuditor = Boolean(current.isAuditor);
  return true;
}

// An Audit & QA session past a staff gate: a read goes through (and what it
// opened is recorded - their own activity is auditable too); anything else
// is refused (authenticate already stopped it - this is the second lock).
async function auditorGate(req, res, next) {
  if (!isRead(req)) return auditorMayWrite(req) ? next() : res.status(403).json(READ_ONLY);
  const accessLog = require('../services/accessLogService');
  const id = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
  await accessLog.record(req, {
    action: 'Audit & QA viewed',
    vacancyId: id(req.params?.vacancyId),
    applicationId: id(req.params?.applicationId),
    detail: { path: String(req.originalUrl || '').split('?')[0] }
  });
  return next();
}

function requireStaffRole(minRole) {
  return async (req, res, next) => {
    if (req.user.type !== 'staff') {
      return res.status(403).json({ error: 'Staff access required' });
    }
    if (!(await loadCurrentStaff(req, res))) return;
    if (req.user.isAuditor) return auditorGate(req, res, next);

    const ownRank = ROLE_RANK[req.user.role] || 0;
    const minRank = ROLE_RANK[minRole] || 0;
    if (ownRank >= minRank) return next();

    // Own role doesn't qualify - check for an active delegation before
    // refusing outright.
    const delegationModel = require('../models/delegationModel');
    const delegation = await delegationModel.findActiveForDelegate(req.user.id, new Date());
    if (delegation) {
      const delegatedRank = ROLE_RANK[delegation.delegator.role] || 0;
      if (delegatedRank >= minRank) {
        // Log that this specific request relied on the delegation, not
        // just that a delegation exists - the audit trail should show
        // exactly when it was actually used, not merely when it was active.
        await delegationModel.logUsage(delegation.id, `${req.method} ${req.originalUrl}`);
        req.actingAsDelegateFor = delegation.delegatorId; // available to controllers/audit logging downstream
        return next();
      }
    }

    return res.status(403).json({ error: 'Insufficient role for this action' });
  };
}

// For an action a route gates lower than the action itself needs (a check
// requireStaffRole can't make up front): whether the staff member holds
// minRole by their own role or by an active delegation, logging the
// delegation's use as requireStaffRole does.
async function hasRankOrDelegation(req, minRole) {
  if ((ROLE_RANK[req.user.role] || 0) >= ROLE_RANK[minRole]) return true;
  const delegationModel = require('../models/delegationModel');
  const delegation = await delegationModel.findActiveForDelegate(req.user.id, new Date());
  if (delegation && (ROLE_RANK[delegation.delegator.role] || 0) >= ROLE_RANK[minRole]) {
    await delegationModel.logUsage(delegation.id, `${req.method} ${req.originalUrl}`);
    req.actingAsDelegateFor = delegation.delegatorId;
    return true;
  }
  return false;
}

// Staff account administration. Deliberately outside ROLE_RANK: a system
// administrator manages accounts, and approves nothing unless they also
// hold an HR role - and no HR role, however senior, manages accounts.
function requireSystemAdmin() {
  return async (req, res, next) => {
    if (req.user.type !== 'staff') {
      return res.status(403).json({ error: 'Staff access required' });
    }
    if (!(await loadCurrentStaff(req, res))) return;
    if (!req.user.isSystemAdmin) {
      return res.status(403).json({ error: 'Only a system administrator can do this' });
    }
    next();
  };
}

// The audit log (adminAuditController): system administrators, and Audit &
// QA accounts, read-only.
function requireSystemAdminOrAuditor() {
  return async (req, res, next) => {
    if (req.user.type !== 'staff') return res.status(403).json({ error: 'Staff access required' });
    if (!(await loadCurrentStaff(req, res))) return;
    if (req.user.isAuditor) return auditorGate(req, res, next);
    if (!req.user.isSystemAdmin) return res.status(403).json({ error: 'Only a system administrator or Audit & QA can see this' });
    next();
  };
}

// A system administrator, or staff at minRole or above - for settings both
// look after (the Settings page).
function requireSystemAdminOrRole(minRole) {
  const byRole = requireStaffRole(minRole);
  return async (req, res, next) => {
    if (req.user.type !== 'staff') return res.status(403).json({ error: 'Staff access required' });
    if (!(await loadCurrentStaff(req, res))) return;
    if (req.user.isSystemAdmin) return next();
    return byRole(req, res, next);
  };
}

// The account as it is now, like loadCurrentStaff: once a candidate's data
// is erased their open sessions end at once rather than at token expiry
// (which would leave the anonymised account writable). Refreshes
// req.user.candidateType, which can change at a first Microsoft sign-in.
// A session issued before the password was last reset (tokenVersion moved
// on, `tv` in the token) is over too. Returns the account, or null after
// answering 401. Shared with the file route (fileController).
async function loadCurrentCandidate(req, res) {
  const candidateModel = require('../models/candidateModel');
  const current = await candidateModel.findAuthState(req.user.id);
  if (!current || current.purgedAt) {
    res.status(401).json({ error: 'This account has been closed' });
    return null;
  }
  if ((current.tokenVersion ?? 0) !== (req.user.tv ?? 0)) {
    res.status(401).json({ error: 'Your session has ended - please sign in again' });
    return null;
  }
  // An account that has become Internal since its token was issued, on the public site.
  const refused = sessionRefusal(req.site, req.user, current.candidateType);
  if (refused) {
    res.status(401).json({ error: refused, code: 'WRONG_SITE' });
    return null;
  }
  // The public careers site is closed (config/externalSite.js): External accounts can do nothing meanwhile.
  if (current.candidateType === 'External' && !externalSiteOpen()) {
    refuseClosed(res);
    return null;
  }
  return current;
}

async function requireCandidate(req, res, next) {
  if (req.user.type !== 'candidate') {
    return res.status(403).json({ error: 'Candidate access required' });
  }
  const current = await loadCurrentCandidate(req, res);
  if (!current) return;
  req.user.candidateType = current.candidateType;
  next();
}

function optionalAuthenticate(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return next(); // proceed anonymously - this endpoint is public

  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    // Invalid/expired token on a public browsing endpoint - fail open to
    // anonymous rather than blocking the request entirely.
    return next();
  }
  // A session the site doesn't accept is refused, not ignored (siteStamp.js).
  const refused = sessionRefusal(req.site, req.user);
  if (refused) {
    req.user = undefined;
    return res.status(401).json({ error: refused, code: 'WRONG_SITE' });
  }
  next();
}

module.exports = {
  authenticate, optionalAuthenticate, requireStaffRole, hasRankOrDelegation, requireSystemAdmin, requireSystemAdminOrAuditor, requireSystemAdminOrRole,
  requireCandidate, loadCurrentCandidate, auditAccessEnded, ROLE_RANK, READ_ONLY
};
