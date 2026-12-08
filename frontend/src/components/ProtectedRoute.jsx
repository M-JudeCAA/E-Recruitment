import React from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../models/AuthContext';
import { isStaffPort } from '../staffPort';
import { isInternalPort } from '../internalPort';

const ROLE_RANK = { HR_Officer: 1, Senior_HR_Officer: 2, Principal_HR_Officer: 3, Manager: 4, Director: 5 };

// Where a signed-in staff member belongs: Manager/Director on the Executive
// Overview, other HR roles on the operational Home, and an accounts-only
// system administrator (no HR role) on Staff accounts.
export function staffHome(staff) {
  // Audit & QA has nothing waiting for them - they start on the vacancies.
  if (staff?.isAuditor) return '/hr';
  if (!staff?.role) return staff?.isSystemAdmin ? '/hr/staff-accounts' : '/staff/login';
  // Every HR role lands on the Inbox - what is waiting for them.
  return '/hr/inbox';
}

// Guards the unauthenticated staff entry points (login, forgot/reset
// password) so they only render from the staff-only port - reached
// directly by URL on the guest port otherwise, since removing the navbar
// link (Navbar.jsx) only hides the link, not the route itself.
export function RequireStaffPort({ children }) {
  if (!isStaffPort()) return <Navigate to="/" replace />;
  return children;
}

// Mirror image of RequireStaffPort: gates every guest/candidate-facing
// route (the landing page, register, candidate login, the dashboard,
// apply, etc.) so none of them render from the staff-only port - a staff
// member opening that port directly always lands on staff login instead,
// no matter which guest URL they typed or had bookmarked. A layout route
// (like PaddedLayout below), so App.jsx wraps a whole group of routes in
// it at once rather than repeating this on every single one.
export function GuestPortGate() {
  if (isStaffPort()) return <Navigate to="/staff/login" replace />;
  // Internal Careers has no public pages: every guest URL lands on its home.
  if (isInternalPort()) return <Navigate to="/careers" replace />;
  return <Outlet />;
}

// Internal Careers (internalPort.js): its pages render only on its own port;
// anywhere else they go to the public site's home.
export function InternalPortGate() {
  if (!isInternalPort()) return <Navigate to="/" replace />;
  return <Outlet />;
}

// An Internal candidate's session (Microsoft sign-in), else the sign-in page,
// remembering where they were going.
export function RequireInternalCandidate({ children }) {
  const { candidate } = useAuth();
  const location = useLocation();
  if (!candidate || candidate.candidateType !== 'Internal') {
    const back = location.pathname === '/careers' ? '' : `?returnTo=${encodeURIComponent(location.pathname)}`;
    return <Navigate to={`/careers/sign-in${back}`} replace />;
  }
  return children;
}

export function RequireStaff({ minRole = 'HR_Officer', children }) {
  const { staff } = useAuth();
  if (!staff) return <Navigate to="/staff/login" replace />;
  // Audit & QA reads every staff page (the server refuses any change).
  if (!staff.isAuditor && (ROLE_RANK[staff.role] || 0) < (ROLE_RANK[minRole] || 0)) {
    // Browser history is a per-tab stack of URLs, not per-account - it has
    // no idea a different, higher-privileged account was signed in when a
    // page like this was last visited. Back (or a stale bookmark, or a
    // link shared by someone with more access) can land the CURRENT
    // account on a URL it no longer has permission for. A bare dead-end
    // message here used to be the result; sending them to wherever they
    // actually belong instead - same landing logic StaffLogin.jsx uses
    // right after a fresh login - is far more useful and matches how the
    // "not authenticated at all" branch above already behaves.
    return <Navigate to={staffHome(staff)} replace />;
  }
  return children;
}

// Staff account administration - system administrators only, whatever HR
// role anyone holds (backend: requireSystemAdmin).
export function RequireSystemAdmin({ children }) {
  const { staff } = useAuth();
  if (!staff) return <Navigate to="/staff/login" replace />;
  if (!staff.isSystemAdmin) return <Navigate to={staffHome(staff)} replace />;
  return children;
}

// Settings & data - a system administrator, or Manager+ (backend:
// requireSystemAdminOrRole).
// The audit log - system administrators and Audit & QA (backend:
// requireSystemAdminOrAuditor).
export function RequireSystemAdminOrAuditor({ children }) {
  const { staff } = useAuth();
  if (!staff) return <Navigate to="/staff/login" replace />;
  if (!staff.isSystemAdmin && !staff.isAuditor) return <Navigate to={staffHome(staff)} replace />;
  return children;
}

export function RequireSystemAdminOrRole({ minRole, children }) {
  const { staff } = useAuth();
  if (!staff) return <Navigate to="/staff/login" replace />;
  if (!staff.isSystemAdmin && !staff.isAuditor && (ROLE_RANK[staff.role] || 0) < (ROLE_RANK[minRole] || 0)) return <Navigate to={staffHome(staff)} replace />;
  return children;
}

export function RequireCandidate({ children }) {
  const { candidate } = useAuth();
  const location = useLocation();
  if (!candidate) {
    // Remembers the page the candidate was trying to reach (an Advert
    // User clicking Apply while logged out, most importantly) so login/
    // register can send them back afterward instead of stranding them on
    // a generic dashboard. See CandidateLogin.jsx/Register.jsx.
    return <Navigate to={`/login?returnTo=${encodeURIComponent(location.pathname)}`} replace />;
  }
  return children;
}
