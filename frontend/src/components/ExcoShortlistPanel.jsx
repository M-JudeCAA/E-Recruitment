import React, { useCallback, useEffect, useState } from 'react';
import { Printer, FileText, Gavel } from 'lucide-react';
import staffClient from '../models/staffApiClient';
import { printFromApi } from '../utils/printDocument';
import { ReportButton } from './ReportViewer';
import Card from './Card';
import Button from './Button';
import Alert from './Alert';
import ExcoDecisionForm, { ExcoDecisionHistory } from './ExcoDecisionForm';
import { hintText, sectionLabel } from './interviews/formStyles';
import DocumentLink from './DocumentLink';
import { showDate } from '../utils/dates';

// EXCO decides on the interview shortlist outside the system. Once a
// Principal HR Officer or Manager has sent the committee's shortlist to the
// DHRA (the Committee tab), the DHRA presents the shortlisting report to EXCO
// (the one-page sheet where no committee ran) and HR records EXCO's decision
// from the signed minute (ExcoDecisionForm): approved, with candidates struck
// off, or rejected - back to HR to send again, or the recruitment ended. The
// interview panel, then the bookings, follow it (15 Dec 2026). Candidates are told (shortlisted, or not successful -
// never that EXCO struck them off) only then, and no first interview can be
// booked before (backend excoShortlistController).

const ROLE_RANK = { HR_Officer: 1, Senior_HR_Officer: 2, Principal_HR_Officer: 3, Manager: 4, Director: 5 };
export default function ExcoShortlistPanel({ vacancyId, staffRole, onChanged }) {
  const canAttach = (ROLE_RANK[staffRole] || 0) >= ROLE_RANK.HR_Officer;
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    staffClient.get(`/api/vacancies/${vacancyId}/exco-shortlist`)
      .then((res) => setData(res.data))
      .catch((err) => setError(err.response?.data?.error || 'Could not load the EXCO shortlist'));
  }, [vacancyId]);
  useEffect(() => { load(); }, [load]);

  if (!data || (data.awaiting.length === 0 && data.approvals.length === 0 && !data.decisions?.length)) {
    return error ? <Alert type="error" message={error} /> : null;
  }

  // EXCO receives the shortlisting report where a committee ran (opened in
  // the report viewer, signed copy and Word copy); else the one-page sheet.
  const print = async () => {
    const problem = await printFromApi(staffClient, `/api/documents/vacancies/${vacancyId}/exco-shortlist`);
    if (problem) setError(problem);
  };

  const record = async (body) => {
    setBusy(true); setError(''); setNotice('');
    try {
      const res = await staffClient.post(`/api/vacancies/${vacancyId}/exco-shortlist`, body);
      const d = res.data;
      setNotice(d.decision === 'Rejected'
        ? (d.nextStep === 'EndRecruitment'
          ? 'EXCO’s rejection is recorded and the recruitment has been ended - the applicants have been told. The vacancy can now be readvertised.'
          : 'EXCO’s rejection is recorded. The shortlist is back under review - propose a new one on the Committee tab.')
        : `EXCO’s decision is recorded: ${d.approved} approved for interview${d.struckOff ? `, ${d.struckOff} not taken forward` : ''}${d.notPassedRejected ? `, and ${d.notPassedRejected} applicant${d.notPassedRejected === 1 ? '' : 's'} the committee did not pass taken out of the running` : ''}. The shortlisted candidates have been told, and their interviews can now be scheduled.${d.regretsHeld ? ` The ${d.regretsHeld} unsuccessful applicant${d.regretsHeld === 1 ? ' is' : 's are'} thanked once the vacancy is filled or closed.` : ''}`);
      load();
      onChanged?.();
      return true;
    } catch (err) {
      setError(err.response?.data?.error || 'Could not record EXCO’s decision');
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card accent={data.awaiting.length ? 'var(--color-warning)' : 'var(--color-accent)'}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <Gavel size={20} color="var(--color-primary)" />
        <div style={{ flex: 1, minWidth: 240 }}>
          <strong>EXCO&apos;s decision on the interview shortlist</strong>
          {data.awaiting.length > 0 ? (
            <p style={{ ...hintText, fontSize: 13, margin: '4px 0 0' }}>
              {data.awaiting.length} candidate{data.awaiting.length === 1 ? ' is' : 's are'} waiting for EXCO. The DHRA presents the {data.hasCommitteeReport ? 'shortlisting report' : 'shortlist'} to EXCO;
              record EXCO&apos;s decision here with the signed minute. Until then they aren&apos;t told they&apos;re shortlisted, the interview panel isn&apos;t set up and nobody can be scheduled.
              {data.notPassedToThank > 0 && <> When EXCO&apos;s approval is recorded, the {data.notPassedToThank} applicant{data.notPassedToThank === 1 ? '' : 's'} the
                committee did not pass {data.notPassedToThank === 1 ? 'is' : 'are'} taken out of the running too. Unsuccessful applicants are thanked - told only that the
                application was not successful - once the vacancy is filled or closed.</>}
            </p>
          ) : <p style={{ ...hintText, fontSize: 13, margin: '4px 0 0' }}>Nobody is waiting for EXCO.</p>}
        </div>
        {data.awaiting.length > 0 && (data.hasCommitteeReport
          ? <ReportButton url={`/api/documents/vacancies/${vacancyId}/shortlisting-report`} title="Shortlisting report">Shortlisting report for EXCO</ReportButton>
          : <Button variant="secondary" onClick={print}><Printer size={14} /> Print for EXCO</Button>)}
      </div>
      <Alert type="error" message={error} />
      <Alert type="success" message={notice} />

      {data.awaiting.length > 0 && canAttach && (
        <ExcoDecisionForm report="Shortlisting" candidates={data.awaiting.map((a) => ({ applicationId: a.applicationId, candidateName: a.candidateName }))}
          nextSteps={['ReviseShortlist', 'EndRecruitment']} onSubmit={record} busy={busy} />
      )}
      {data.awaiting.length > 0 && !canAttach && <p style={{ ...hintText, marginTop: 8 }}>An HR officer records EXCO&apos;s decision.</p>}

      {data.approvals.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <span style={sectionLabel}>Approved for interview</span>
          {data.approvals.map((a) => (
            <div key={a.id} style={{ fontSize: 13, padding: '6px 0', borderTop: '1px solid var(--color-border)' }}>
              <DocumentLink url={a.documentUrl} name={a.documentName} style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                <FileText size={13} /> {a.documentName}
              </DocumentLink>
              {a.excoReference && <> &middot; {a.excoReference}</>}
              {a.approvedOn && <> &middot; approved {showDate(a.approvedOn)}</>}
              <div style={hintText}>
                {a.approved.length} approved{a.struckOff.length ? `, struck off: ${a.struckOff.map((x) => x.candidateName).join(', ')}` : ''}
                {' '}&middot; attached by {a.uploadedBy?.name} on {showDate(a.uploadedAt)}
              </div>
            </div>
          ))}
        </div>
      )}
      <ExcoDecisionHistory decisions={data.decisions} canAttach={canAttach} onChanged={() => { load(); onChanged?.(); }} />
    </Card>
  );
}
