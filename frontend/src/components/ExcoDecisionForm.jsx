import React, { useEffect, useRef, useState } from 'react';
import { Upload, ArrowUp, ArrowDown, FileText, Gavel } from 'lucide-react';
import Button from './Button';
import Alert from './Alert';
import TextField from './TextField';
import TextArea from './TextArea';
import DocumentLink from './DocumentLink';
import { hintText, sectionLabel } from './interviews/formStyles';
import { showDate } from '../utils/dates';
import staffClient from '../models/staffApiClient';
import { useReportError } from './ErrorDialog';

// EXCO's decision on a report, as HR records it from the signed minute (UAT,
// 8 Dec 2026; backend services/excoDecisionService.js). Two files go with
// it (17 Dec 2026): the final report HR sent to EXCO (required) and EXCO's
// minute (optional when recorded - attached later from the history - but
// the vacancy can't close until every decision has one, and ending the
// recruitment needs it at once): Approved, Approved
// with changes (candidates struck off - and, on the interview report, the
// order of appointment changed, with EXCO's reason) or Rejected (EXCO's
// reasons and what happens next). Used by the EXCO shortlist step
// (ExcoShortlistPanel) and the interview panel (InterviewPanel).

const DECISIONS = [
  ['Approved', 'Approved'],
  ['ApprovedWithChanges', 'Approved with changes'],
  ['Rejected', 'Rejected']
];
const STEP_LABELS = {
  ReviseShortlist: 'Back to HR - propose a new interview shortlist (from the committee’s ranking, or a fresh committee)',
  EndRecruitment: 'End the recruitment - close the vacancy, tell the applicants, then readvertise',
  ReopenPanel: 'Reopen the interview panel - the panelists review their scores, then HR closes it again',
  ReopenStage: 'Reopen the stage - the results are recorded again (and the assessors told why), then HR closes it again'
};
const DECISION_WORDS = { Approved: 'Approved', ApprovedWithChanges: 'Approved with changes', Rejected: 'Rejected' };
const choice = (active) => ({
  padding: '6px 12px', borderRadius: 'var(--radius-sm)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 600,
  border: `1px solid ${active ? 'var(--color-primary)' : 'var(--color-border)'}`,
  background: active ? 'var(--color-primary)' : 'var(--color-bg)', color: active ? '#fff' : 'var(--color-text)'
});

/**
 * candidates: [{ applicationId, candidateName }] in the order EXCO received
 * them (the panel's ranking for the interview report). onSubmit(FormData)
 * returns a promise; true clears the form.
 */
export default function ExcoDecisionForm({ report, reportLabel, candidates, allowReorder = false, nextSteps, onSubmit, busy }) {
  const [decision, setDecision] = useState('Approved');
  const [struck, setStruck] = useState([]);
  const [order, setOrder] = useState(candidates.map((c) => c.applicationId));
  const [reorderReason, setReorderReason] = useState('');
  const [comments, setComments] = useState('');
  const [nextStep, setNextStep] = useState('');
  const [reference, setReference] = useState('');
  const [decidedOn, setDecidedOn] = useState('');
  const [file, setFile] = useState(null);
  const [minute, setMinute] = useState(null);
  const [error, setError] = useState('');
  const fileRef = useRef(null);
  const minuteRef = useRef(null);
  const ids = candidates.map((c) => c.applicationId).join(',');
  useEffect(() => { setOrder(candidates.map((c) => c.applicationId)); setStruck([]); }, [ids]); // eslint-disable-line react-hooks/exhaustive-deps

  const nameOf = (id) => candidates.find((c) => c.applicationId === id)?.candidateName;
  const remaining = order.filter((id) => !struck.includes(id));
  const panelOrder = candidates.map((c) => c.applicationId).filter((id) => !struck.includes(id));
  const reordered = allowReorder && remaining.some((id, i) => id !== panelOrder[i]);
  const changes = decision === 'ApprovedWithChanges';
  const move = (id, by) => {
    const next = [...order];
    const i = next.indexOf(id);
    const j = i + by;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    setOrder(next);
  };

  const ending = decision === 'Rejected' && nextStep === 'EndRecruitment';
  const problem = !file ? 'Attach the final report HR sent to EXCO'
    : decision === 'Rejected' && !nextStep ? 'Choose what happens next'
      : ending && !minute ? 'Attach EXCO’s minute - ending the recruitment closes the vacancy, which needs it'
      : decision === 'Rejected' && comments.trim().length < 10 ? 'Record EXCO’s reasons for rejecting it (10 characters or more)'
        : changes && !struck.length && !reordered ? (allowReorder ? 'Mark who EXCO struck off or change the order - or record it as Approved' : 'Tick who EXCO struck off - or record it as Approved')
          : changes && candidates.length && remaining.length === 0 ? 'EXCO struck off everyone - record it as Rejected instead'
            : changes && reordered && reorderReason.trim().length < 10 ? 'Record EXCO’s reason for changing the order (10 characters or more)'
              : '';

  const submit = async () => {
    setError('');
    const body = new FormData();
    body.append('report', file);
    if (minute) body.append('minute', minute);
    body.append('decision', decision);
    body.append('excoReference', reference);
    if (decidedOn) body.append('approvedOn', decidedOn);
    if (comments.trim()) body.append('comments', comments.trim());
    if (decision === 'Rejected') body.append('nextStep', nextStep);
    if (changes) {
      body.append('struckOff', JSON.stringify(struck));
      if (allowReorder) {
        body.append('order', JSON.stringify(remaining));
        if (reordered) body.append('reorderReason', reorderReason.trim());
      }
    }
    const ok = await onSubmit(body);
    if (ok) {
      setDecision('Approved'); setStruck([]); setComments(''); setNextStep(''); setReference(''); setDecidedOn(''); setFile(null); setMinute(null); setReorderReason('');
      if (fileRef.current) fileRef.current.value = '';
      if (minuteRef.current) minuteRef.current.value = '';
    }
  };

  return (
    <div style={{ marginTop: 12 }}>
      <span style={sectionLabel}>EXCO&apos;s decision on the {reportLabel || (report === 'Interview' ? 'interview report' : 'shortlisting report')}</span>
      <div role="radiogroup" aria-label="EXCO's decision" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
        {DECISIONS.map(([value, label]) => (
          <button key={value} type="button" role="radio" aria-checked={decision === value} style={choice(decision === value)} onClick={() => setDecision(value)}>{label}</button>
        ))}
      </div>

      {changes && candidates.length > 0 && (
        <div style={{ marginBottom: 12 }}>
          <span style={{ ...hintText, display: 'block', marginBottom: 6 }}>
            {allowReorder ? 'Tick anyone EXCO did not approve for appointment, and set the order EXCO approved.' : report === 'Stage' ? 'Tick anyone who passed whom EXCO did not let go on.' : 'Tick anyone EXCO did not approve for interview.'}
            {' '}Each is thanked and told only that their application was not successful - once the vacancy is filled or closed, not now.
          </span>
          {(allowReorder ? order : candidates.map((c) => c.applicationId)).map((id, i) => {
            const out = struck.includes(id);
            return (
              <div key={id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 0', borderTop: '1px solid var(--color-border)' }}>
                {allowReorder && <span style={{ ...hintText, width: 22 }}>{out ? '' : remaining.indexOf(id) + 1}</span>}
                <label style={{ fontSize: 14, display: 'flex', gap: 6, alignItems: 'center', flex: 1, textDecoration: out ? 'line-through' : 'none' }}>
                  <input type="checkbox" aria-label={`Struck off: ${nameOf(id)}`} checked={out}
                    onChange={(e) => setStruck(e.target.checked ? [...struck, id] : struck.filter((x) => x !== id))} />
                  {nameOf(id)}
                  {allowReorder && <span style={hintText}>· panel rank {candidates.findIndex((c) => c.applicationId === id) + 1}</span>}
                </label>
                {allowReorder && !out && (
                  <>
                    <Button variant="ghost" aria-label={`Move ${nameOf(id)} up`} style={{ padding: '2px 6px' }} disabled={i === 0} onClick={() => move(id, -1)}><ArrowUp size={13} /></Button>
                    <Button variant="ghost" aria-label={`Move ${nameOf(id)} down`} style={{ padding: '2px 6px' }} disabled={i === order.length - 1} onClick={() => move(id, 1)}><ArrowDown size={13} /></Button>
                  </>
                )}
              </div>
            );
          })}
          {reordered && (
            <TextArea label="EXCO's reason for changing the order of appointment (recorded with the decision)" required value={reorderReason} onChange={(e) => setReorderReason(e.target.value)} />
          )}
        </div>
      )}

      {decision === 'Rejected' && (
        <div role="radiogroup" aria-label="What happens next" style={{ display: 'grid', gap: 6, marginBottom: 12 }}>
          <span style={hintText}>What happens next</span>
          {nextSteps.map((step) => (
            <label key={step} style={{ fontSize: 14, display: 'flex', gap: 6, alignItems: 'flex-start' }}>
              <input type="radio" name={`next-${report}`} checked={nextStep === step} onChange={() => setNextStep(step)} /> {STEP_LABELS[step]}
            </label>
          ))}
        </div>
      )}

      <TextArea label={decision === 'Rejected' ? "EXCO's reasons (required)" : "EXCO's comments (optional)"} required={decision === 'Rejected'}
        value={comments} onChange={(e) => setComments(e.target.value)} />
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
        <TextField label="EXCO minute number (optional)" value={reference} onChange={(e) => setReference(e.target.value)} placeholder="e.g. EXCO MIN 31/2026" />
        <TextField label="Date of EXCO's decision (optional)" type="date" value={decidedOn} onChange={(e) => setDecidedOn(e.target.value)} />
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12, margin: '4px 0 10px' }}>
        <label style={{ display: 'grid', gap: 4, fontSize: 14 }}>
          <span><strong>Final report</strong> (required)</span>
          <span style={hintText}>The report HR sent to EXCO, as signed - PDF, Word or a scan.</span>
          <input ref={fileRef} type="file" accept=".pdf,.doc,.docx,.jpg,.jpeg,.png" aria-label="Final report" onChange={(e) => setFile(e.target.files?.[0] || null)} style={{ fontSize: 14 }} />
        </label>
        <label style={{ display: 'grid', gap: 4, fontSize: 14 }}>
          <span><strong>EXCO minute</strong> ({ending ? 'required to end the recruitment' : 'optional'})</span>
          <span style={hintText}>Can be attached later - the vacancy can&apos;t be closed until it is.</span>
          <input ref={minuteRef} type="file" accept=".pdf,.doc,.docx,.jpg,.jpeg,.png" aria-label="EXCO minute" onChange={(e) => setMinute(e.target.files?.[0] || null)} style={{ fontSize: 14 }} />
        </label>
      </div>
      <Alert type="error" message={error} />
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <Button onClick={submit} disabled={Boolean(problem)} loading={busy} loadingText="Recording..."><Upload size={14} /> Record EXCO&apos;s decision</Button>
      </div>
      {problem && <p style={{ ...hintText, marginTop: 6 }}>{problem}.</p>}
    </div>
  );
}

/** A decision recorded without EXCO's minute: attach it here. */
function MinuteMissing({ decision, onChanged, canAttach }) {
  const reportError = useReportError();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef(null);
  const attach = async (file) => {
    if (!file) return;
    setBusy(true); setError('');
    try {
      const body = new FormData();
      body.append('minute', file);
      await staffClient.post(`/api/vacancies/${decision.vacancyId}/exco-decisions/${decision.id}/minute`, body);
      onChanged?.();
    } catch (err) {
      setError(reportError(err, 'Could not attach the minute'));
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };
  return (
    <div style={{ ...hintText, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', color: 'var(--color-warning-text, #8a5a00)' }}>
      <span>EXCO&apos;s minute is not attached yet - the vacancy can&apos;t be closed until it is.</span>
      {canAttach && (
        <>
          <input ref={inputRef} type="file" accept=".pdf,.doc,.docx,.jpg,.jpeg,.png" aria-label="Attach EXCO's minute" style={{ display: 'none' }} onChange={(e) => attach(e.target.files?.[0])} />
          <Button variant="ghost" style={{ padding: '2px 8px', fontSize: 13 }} loading={busy} loadingText="Attaching..." onClick={() => inputRef.current?.click()}><Upload size={13} /> Attach minute</Button>
        </>
      )}
      {error && <span role="alert" style={{ color: 'var(--color-danger)' }}>{error}</span>}
    </div>
  );
}

/** Every decision EXCO made on the report, newest first. */
export function ExcoDecisionHistory({ decisions, onChanged, canAttach = true }) {
  if (!decisions?.length) return null;
  return (
    <div style={{ marginTop: 12 }}>
      <span style={sectionLabel}>EXCO&apos;s decisions</span>
      {decisions.map((d) => (
        <div key={d.id} style={{ fontSize: 13, padding: '6px 0', borderTop: '1px solid var(--color-border)' }}>
          <Gavel size={13} /> <strong>{DECISION_WORDS[d.decision]}</strong>
          {d.excoReference && <> · {d.excoReference}</>}
          {d.decidedOn && <> · {showDate(d.decidedOn)}</>}
          {d.reportUrl && <>{' · '}<DocumentLink url={d.reportUrl} name={d.reportName} style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}><FileText size={13} /> Final report</DocumentLink></>}
          {d.documentUrl
            ? <>{' · '}<DocumentLink url={d.documentUrl} name={d.documentName} style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}><FileText size={13} /> {d.reportUrl ? 'EXCO minute' : d.documentName}</DocumentLink></>
            : <MinuteMissing decision={d} onChanged={onChanged} canAttach={canAttach} />}
          {d.nextStep && <div style={hintText}>Next: {STEP_LABELS[d.nextStep]}</div>}
          {d.comments && <div style={{ ...hintText, whiteSpace: 'pre-wrap' }}>EXCO: {d.comments}</div>}
          {d.changes?.struckOff?.length > 0 && <div style={hintText}>Struck off: {d.changes.struckOff.map((s) => s.candidateName).join(', ')}</div>}
          {d.changes?.reordered?.length > 0 && (
            <div style={hintText}>
              Order changed: {d.changes.reordered.map((r) => `${r.candidateName} (panel ${r.panelRank} → EXCO ${r.excoRank})`).join(', ')}
              {d.changes.reorderReason && <> - {d.changes.reorderReason}</>}
            </div>
          )}
          <div style={hintText}>Recorded by {d.recordedBy?.name || 'HR'} on {showDate(d.recordedAt)}</div>
        </div>
      ))}
    </div>
  );
}
