import React, { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import staffClient from '../models/staffApiClient';
import { useLiveRefresh } from '../models/dashboardSocket';
import { useAuth } from '../models/AuthContext';
import { refreshInbox } from '../models/useInbox';
import HRSidebar from '../components/HRSidebar';
import Alert from '../components/Alert';
import Button from '../components/Button';
import TextArea from '../components/TextArea';
import Skeleton from '../components/Skeleton';
import DocumentLink from '../components/DocumentLink';
import AuditTrail from '../components/AuditTrail';
import { PageTop, Panel, Table, Pill, Chips, SidePanel, KeyValues, formatDay, rankOf, ROLE_RANK } from '../components/workspace/ui';
import { useEmploymentCheckRequired } from '../models/siteStatus';
import { useReportError } from '../components/ErrorDialog';

// Employment checks (/hr/verification): internal candidates whose UCAA
// employment details wait for HR's check. They can't submit applications
// until verified (backend utils/employmentCheck.js), so HR works from here
// rather than from an application. Anyone in HR (never for themselves) verifies or
// flags a discrepancy, with comments or the candidate's appointment letter
// (backend services/internalVerificationService.js); the candidate is told
// either way. Nobody sees or checks their own profile.

const STATUS = {
  Pending: { tone: 'warn', label: 'Waiting' },
  Discrepancy_Flagged: { tone: 'bad', label: 'Discrepancy' },
  HR_Verified: { tone: 'ok', label: 'Verified' }
};
const SECTION = { fontSize: 14, margin: '20px 0 8px' };

// How the history and the earlier check word the profile's stored fields.
const DECISION_WORDS = { Pending: 'Waiting for HR', HR_Verified: 'Verified', Discrepancy_Flagged: 'Doesn’t match HR records' };
const day = (v) => formatDay(v);
const HISTORY_LABELS = {
  verificationStatus: { label: 'Check', values: DECISION_WORDS },
  verificationEvidenceType: { label: 'Evidence', values: { Comments: 'Comments', ManagerRecommendationLetter: 'Appointment letter' } },
  verificationComments: { label: 'Comments' },
  supportingDocumentUrl: { label: 'Appointment letter', values: () => 'Attached' },
  employeeId: { label: 'Employee number' },
  position: { label: 'Job title' },
  department: { label: 'Department' },
  dateJoined: { label: 'Joined UCAA', values: day }
};
const changeWords = (field, value) => {
  if (value === null || value === undefined || value === '') return '—';
  const values = HISTORY_LABELS[field]?.values;
  return (typeof values === 'function' ? values(value) : values?.[value]) || String(value);
};

// A check back with HR after the candidate changed the details: the earlier
// decision, and what they changed since.
function EarlierCheck({ check }) {
  const changes = Object.entries(check.changes || {});
  return (
    <Alert type={check.decision === 'Discrepancy_Flagged' ? 'warning' : 'info'} message={(
      <>
        <strong>Earlier check: {DECISION_WORDS[check.decision]}</strong>
        {check.by && <> - {check.by}</>}, {formatDay(check.at)}.
        {check.comments && <div style={{ marginTop: 4 }}>&ldquo;{check.comments}&rdquo;</div>}
        {changes.length > 0 && (
          <div style={{ marginTop: 6 }}>
            Changed since:
            <ul style={{ margin: '2px 0 0', paddingLeft: 18 }}>
              {changes.map(([field, { from, to }]) => (
                <li key={field}>{HISTORY_LABELS[field]?.label || field}: {changeWords(field, from)} &rarr; {changeWords(field, to)}</li>
              ))}
            </ul>
          </div>
        )}
      </>
    )} />
  );
}

function waitingFor(since) {
  const days = Math.floor((Date.now() - new Date(since)) / 86400000);
  return days <= 0 ? 'Today' : days === 1 ? '1 day' : `${days} days`;
}

function CheckPanel({ person, canDecide, onClose, onDecided }) {
  const [comments, setComments] = useState('');
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');
  const reportError = useReportError();
  const enough = Boolean(comments.trim()) || Boolean(file);

  const decide = async (decision) => {
    setBusy(decision); setError('');
    try {
      const form = new FormData();
      form.append('decision', decision);
      if (comments.trim()) form.append('comments', comments.trim());
      if (file) form.append('recommendationLetter', file);
      await staffClient.patch(`/api/verification/candidates/${person.candidateId}/verify`, form,
        { headers: { 'Content-Type': 'multipart/form-data' } });
      onDecided(decision === 'HR_Verified'
        ? `${person.name}'s employment is verified. They have been told they can now apply.`
        : `A discrepancy is recorded for ${person.name}. They have been asked to check their details or contact HR.`);
    } catch (err) {
      setError(reportError(err, 'Could not save the decision'));
    } finally {
      setBusy(null);
    }
  };

  const status = STATUS[person.status] || STATUS.Pending;
  return (
    <SidePanel
      title={person.name}
      eyebrow="Employment check"
      badges={<Pill tone={status.tone}>{status.label}</Pill>}
      onClose={onClose}
      footer={canDecide && person.status === 'Pending' ? (
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <Button variant="ghost" disabled={!enough || Boolean(busy)} loading={busy === 'Discrepancy_Flagged'} loadingText="Saving..."
            onClick={() => decide('Discrepancy_Flagged')}>Flag discrepancy</Button>
          <Button disabled={!enough || Boolean(busy)} loading={busy === 'HR_Verified'} loadingText="Saving..."
            onClick={() => decide('HR_Verified')}>Verify employment</Button>
        </div>
      ) : null}
    >
      <Alert type="error" message={error} />
      {person.status === 'Pending' && person.previousCheck && <EarlierCheck check={person.previousCheck} />}
      <h3 style={SECTION}>What they told us</h3>
      <KeyValues rows={[
        ['Email', person.email],
        ['Phone', person.phone],
        ['Department', person.department],
        ['Job title', person.position],
        ['Employee number', person.employeeId],
        ['Joined UCAA', person.dateJoined ? formatDay(person.dateJoined) : null],
        ['Waiting since', formatDay(person.waitingSince)]
      ]} />

      {person.applications.some((a) => a.waitingToSubmit) && (
        <>
          <h3 style={SECTION}>Waiting to submit</h3>
          <p className="ws-note" style={{ marginTop: 0 }}>
            Set to submit when verified: verifying sends these in at once, counted as on time.
          </p>
          <ul style={{ margin: '0 0 16px', paddingLeft: 18, fontSize: 14 }}>
            {person.applications.filter((a) => a.waitingToSubmit).map((a) => (
              <li key={a.id}>{a.jobRef} · {a.title}{a.deadline ? ` · closes ${formatDay(a.deadline)}` : ''}</li>
            ))}
          </ul>
        </>
      )}

      {person.applications.some((a) => !a.waitingToSubmit) && (
        <>
          <h3 style={SECTION}>Applications in progress</h3>
          <p className="ws-note" style={{ marginTop: 0 }}>Made before checks were required - they can't be shortlisted until this is verified.</p>
          <ul style={{ margin: '0 0 16px', paddingLeft: 18, fontSize: 14 }}>
            {person.applications.filter((a) => !a.waitingToSubmit).map((a) => (
              <li key={a.id}><Link to={`/hr/vacancy/${a.vacancyId}?tab=applicants`}>{a.jobRef}</Link> · {a.title}</li>
            ))}
          </ul>
        </>
      )}

      {person.checkedAt && (
        <>
          <h3 style={SECTION}>Last check</h3>
          <KeyValues rows={[
            ['Decision', status.label],
            ['By', person.checkedBy],
            ['On', formatDay(person.checkedAt)],
            ['Comments', person.comments],
            ['Letter', person.supportingDocumentUrl ? <DocumentLink url={person.supportingDocumentUrl} name="Appointment letter" /> : null]
          ]} />
        </>
      )}

      {person.status === 'Discrepancy_Flagged' ? (
        // The candidate's move: their corrected details bring it back here.
        <p className="ws-note">
          Waiting for {person.name} to correct their details. It comes back to the Waiting list when they do, and can be verified then.
        </p>
      ) : canDecide && person.status === 'Pending' ? (
        <>
          <h3 style={SECTION}>Your check</h3>
          <p className="ws-note" style={{ marginTop: 0 }}>
            Confirm the details against HR records (employee number, job title, date joined). Give comments or attach
            their appointment letter - either is kept as the evidence.
          </p>
          <TextArea label="Comments" value={comments} onChange={(e) => setComments(e.target.value)} />
          <label className="ws-note" style={{ display: 'block', marginBottom: 4 }}>Appointment letter (optional; PDF or Word)</label>
          <input type="file" accept=".pdf,.doc,.docx" onChange={(e) => setFile(e.target.files[0] || null)} />
        </>
      ) : !canDecide ? (
        <p className="ws-note">An HR officer verifies employment.</p>
      ) : null}
      <AuditTrail entityType="InternalProfile" entityId={person.candidateId} label="History of checks" labels={HISTORY_LABELS} />
    </SidePanel>
  );
}

export default function EmploymentChecks() {
  const { staff } = useAuth();
  const canDecide = rankOf(staff?.role) >= ROLE_RANK.HR_Officer;
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState('waiting');
  const [rows, setRows] = useState(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  // Switched off on a test server (backend utils/employmentCheck.js): nobody
  // waits for a check, so the Waiting and Discrepancies lists are empty; every
  // internal candidate is still under "All", where HR can record checks.
  const required = useEmploymentCheckRequired() !== false;

  const load = useCallback(() => staffClient.get('/api/verification/pending', { params: filter === 'all' ? { include: 'all' } : {} })
    .then((res) => { setRows(res.data); setError(''); })
    .catch((err) => { setRows([]); setError(err.response?.data?.error || 'Could not load the employment checks'); }), [filter]);
  useEffect(() => { load(); }, [load]);
  useLiveRefresh(load); // live: changes made elsewhere show without a refresh

  const openId = Number(params.get('open')) || null;
  const open = (rows || []).find((p) => p.candidateId === openId) || null;
  const setOpen = (id) => setParams(id ? { open: String(id) } : {}, { replace: true });

  const shown = (rows || []).filter((p) => (filter === 'flagged' ? p.status === 'Discrepancy_Flagged'
    : filter === 'waiting' ? p.status === 'Pending' : true));

  const columns = [
    { key: 'name', label: 'Candidate', render: (p) => <><span className="t">{p.name}</span><div className="s">{p.email}</div></> },
    { key: 'job', label: 'Department and job title', render: (p) => <><span>{p.department || '—'}</span><div className="s">{p.position || ''}</div></> },
    { key: 'employeeId', label: 'Employee number', render: (p) => <span className="s ws-mono">{p.employeeId || '—'}</span> },
    { key: 'status', label: 'Status', width: 120, render: (p) => { const s = STATUS[p.status] || STATUS.Pending; return <Pill tone={s.tone}>{s.label}</Pill>; } },
    required && { key: 'waiting', label: 'Waiting', width: 100, render: (p) => (p.status === 'HR_Verified' ? <span className="s">—</span> : waitingFor(p.waitingSince)) },
    { key: 'apps', label: 'Applications', width: 150, render: (p) => {
      const waiting = p.waitingToSubmit || 0;
      const inProgress = p.applications.length - waiting;
      if (!p.applications.length) return <span className="s">None</span>;
      return (
        <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>
          {waiting > 0 && <Pill tone="warn">{waiting} waiting to submit</Pill>}
          {inProgress > 0 && <Pill tone="info">{inProgress} in progress</Pill>}
        </span>
      );
    } }
  ].filter(Boolean);

  return (
    <div style={{ display: 'flex', gap: 'var(--spacing-lg)', alignItems: 'flex-start' }}>
      <HRSidebar active="verification" />
      <div className="ws-page" style={{ flex: 1, minWidth: 0 }}>
        <PageTop
          title="Employment checks"
          subtitle={required ? 'Internal candidates can submit applications only once HR has verified their UCAA employment details.' : 'Not required on this test server.'}
        />
        {!required && (
          <Alert type="info" message="The employment check is switched off on this test server: internal candidates submit applications and are shortlisted without it, so nobody is waiting. You can still record a check from All internal candidates." />
        )}
        <Alert type="success" message={message} />
        <Alert type="error" message={error} />
        <Chips value={filter} onChange={setFilter} options={[
          { key: 'waiting', label: 'Waiting' },
          { key: 'flagged', label: 'Discrepancies' },
          { key: 'all', label: 'All internal candidates' }
        ]} />
        <Panel padded={false}>
          {!rows ? (
            <div className="ws-panel-b">{[0, 1, 2].map((i) => <Skeleton key={i} width={`${70 - i * 10}%`} height={14} style={{ marginBottom: 12 }} />)}</div>
          ) : (
            <Table rows={shown} getRowKey={(p) => p.candidateId} columns={columns} onRowClick={(p) => setOpen(p.candidateId)}
              emptyText={!required && filter !== 'all' ? 'Nobody - the employment check is switched off on this test server.' : filter === 'waiting' ? 'Nobody is waiting for an employment check.' : 'Nothing to show.'} noun="candidates" />
          )}
        </Panel>
      </div>

      {open && (
        <CheckPanel person={open} canDecide={canDecide} onClose={() => setOpen(null)}
          onDecided={(text) => { setMessage(text); setOpen(null); load(); refreshInbox(); }} />
      )}
    </div>
  );
}
