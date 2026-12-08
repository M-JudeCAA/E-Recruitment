import React from 'react';
import { Inbox, Briefcase, Users, CalendarClock, Award, BarChart3, Network, FileSignature, Share2, Settings, UserCog, ScrollText, UsersRound, BadgeCheck, MessageSquare } from 'lucide-react';
import { isHrDepartment } from '../utils/staffDepartments';
import Sidebar from './Sidebar';
import { useAuth } from '../models/AuthContext';
import { useInbox } from '../models/useInbox';

// Matches backend/src/middleware/auth.js's 5-tier ROLE_RANK.
const ROLE_RANK = { HR_Officer: 1, Senior_HR_Officer: 2, Principal_HR_Officer: 3, Manager: 4, Director: 5 };

// The staff workspace's one navigation, the same shape for every role:
//   My work     - the Inbox: what is waiting for this person (inboxService)
//   Recruitment - vacancies (each with its own workspace), candidates,
//                 interviews, offers & hires
//   Reports     - the recruitment dashboard (every HR role) and applicant
//                 feedback (every HR role and system administrators)
//   Setup       - organisation (overview, with Directorates, Departments
//                 and Positions under its arrow), templates, delegations,
//                 settings, accounts
// Items a role can't use are left out rather than shown and refused. An
// accounts-only system administrator (no HR role) sees applicant feedback
// and Setup.
//
// `active` is the key of the current page; the old keys some pages still
// pass map onto the new items.
const ACTIVE_ALIASES = {
  home: 'inbox', executive: 'inbox', approvals: 'inbox',
  applications: 'candidates', analytics: 'dashboard', departments: 'organisation', 'staff-management': 'delegations'
};

export default function HRSidebar({ active }) {
  const { staff } = useAuth();
  const rank = ROLE_RANK[staff?.role] || 0;
  // Audit & QA sees every page HR does (read-only), but has no Inbox.
  const auditor = Boolean(staff?.isAuditor);
  const seeRank = auditor ? ROLE_RANK.Director : rank;
  const inbox = useInbox({ enabled: Boolean(staff?.role) });
  const items = inbox?.items || [];
  const actionable = items.filter((i) => !i.info);
  // The Inbox's one Employment checks item carries how many are waiting.
  const employmentChecks = items.find((i) => i.key === 'employment-checks')?.count || 0;

  const setup = [
    (staff?.role || auditor) && {
      key: 'organisation', label: 'Organisation', icon: Network, to: '/hr/organisation', section: 'Setup',
      children: [
        { key: 'org-directorates', label: 'Directorates', to: '/hr/organisation/directorates' },
        { key: 'org-departments', label: 'Departments', to: '/hr/organisation/departments' },
        { key: 'org-positions', label: 'Titles', to: '/hr/organisation/positions' }
      ]
    },
    (staff?.role || auditor) && { key: 'templates', label: 'Document templates', icon: FileSignature, to: '/hr/templates', section: 'Setup' },
    seeRank >= ROLE_RANK.Senior_HR_Officer && { key: 'delegations', label: 'Delegations', icon: Share2, to: '/hr/staff-management', section: 'Setup' },
    (staff?.isSystemAdmin || seeRank >= ROLE_RANK.Manager) && { key: 'settings', label: 'Settings & data', icon: Settings, to: '/hr/settings', section: 'Setup' },
    // An HR Manager's own role (not a delegation) in the HR department.
    ROLE_RANK[staff?.role] >= ROLE_RANK.Manager && isHrDepartment(staff?.department) && { key: 'hr-team', label: 'HR team', icon: UsersRound, to: '/hr/team', section: 'Setup' },
    staff?.isSystemAdmin && { key: 'staff-accounts', label: 'Staff accounts', icon: UserCog, to: '/hr/staff-accounts', section: 'Setup' },
    (staff?.isSystemAdmin || auditor) && { key: 'audit-log', label: 'Audit log', icon: ScrollText, to: '/hr/audit-log', section: 'Setup' }
  ].filter(Boolean);

  const feedback = { key: 'feedback', label: 'Applicant feedback', icon: MessageSquare, to: '/hr/feedback', section: 'Reports' };

  const list = !staff?.role && !auditor ? [...(staff?.isSystemAdmin ? [feedback] : []), ...setup] : [
    ...(auditor ? [] : [{ key: 'inbox', label: 'Inbox', icon: Inbox, to: '/hr/inbox', section: 'My work', badge: actionable.length }]),
    { key: 'vacancies', label: 'Vacancies', icon: Briefcase, to: '/hr', section: 'Recruitment' },
    { key: 'candidates', label: 'Candidates', icon: Users, to: '/hr/candidates', section: 'Recruitment' },
    { key: 'verification', label: 'Employment checks', icon: BadgeCheck, to: '/hr/verification', section: 'Recruitment', badge: employmentChecks },
    { key: 'interviews', label: 'Interviews', icon: CalendarClock, to: '/hr/interviews', section: 'Recruitment' },
    { key: 'offers', label: 'Offers & hires', icon: Award, to: '/hr/offers', section: 'Recruitment' },
    { key: 'dashboard', label: 'Dashboard', icon: BarChart3, to: '/hr/dashboard', section: 'Reports' },
    feedback,
    ...setup
  ];

  const acting = inbox?.delegation?.actingFor;
  const delegated = inbox?.delegation?.delegatedTo;
  const until = (d) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const footer = auditor ? (
    <div className="ws-acting">
      <b>Audit &amp; QA</b><br />
      Read-only: you can see everything, but not change anything.
      {staff.auditAccessExpiresAt && <><br />Access until {new Date(staff.auditAccessExpiresAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}.</>}
    </div>
  ) : acting || delegated ? (
    <div className="ws-acting">
      <b>Delegation</b><br />
      {acting && <>You act for {acting.name} until {until(acting.until)}.</>}
      {acting && delegated && <br />}
      {delegated && <>{delegated.name} acts for you until {until(delegated.until)}.</>}
    </div>
  ) : null;

  return <Sidebar items={list} active={ACTIVE_ALIASES[active] || active} storageKey="hrSidebarCollapsed" width={236} title="Menu" variant="rail" mobileTrigger={false} footer={footer} />;
}
