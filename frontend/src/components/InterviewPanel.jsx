import React, { useCallback, useEffect, useState } from 'react';
import { ClipboardList, Crown, PenLine, Trash2, Plus, Send, Link2, ShieldCheck, Undo2, Lock, FileText } from 'lucide-react';
import staffClient from '../models/staffApiClient';
import { useDashboardEvents } from '../models/dashboardSocket';
import Card from './Card';
import Button from './Button';
import Alert from './Alert';
import LoadingState from './LoadingState';
import DocumentLink from './DocumentLink';
import ReasonDialog from './ReasonDialog';
import ExcoDecisionForm, { ExcoDecisionHistory } from './ExcoDecisionForm';
import { useConfirm } from './ConfirmDialog';
import { useReportError } from './ErrorDialog';
import { AddMemberForm } from './ShortlistCommittee';
import { inputStyle, sectionLabel, hintText, chipStyle } from './interviews/formStyles';
import { ReportButton } from './ReportViewer';
import SheetLock from './SheetLock';
import SheetSection from './SheetSection';
import SeatHandovers from './SeatHandovers';
import PanelistMarksEntry from './interviews/PanelistMarksEntry';
import {
  sheetTotal, overTotalAt, formatScore, finalScore, finalScoreLine, assessmentsProblem, TOTAL_MARKS, MAX_COMPETENCY_WEIGHT, MAX_ASSESSMENTS
} from '../utils/interviewPanel';
import { showDate } from '../utils/dates';

// HR's side of a vacancy's interview panel (backend interviewPanelController.js,
// UAT 8 Dec 2026 - interviews scored in the system instead of on paper).
// Setup: the score sheet (criteria with marks adding up to 100, and the
// final interview's other assessments, each a share of the final mark -
// 15 Dec 2026) and the panel - anyone at UCAA, one chair,
// optionally a secretary - nominated by HR and approved by the DHRA.
// Scoring: panelists score each candidate through their private links (the
// secretary doesn't score; 14 Dec 2026); HR sees who has scored, the panel's
// marks once everyone has, follows the assessment marks the secretary enters
// with the signed sheets (entering one when the secretary can't), and closes the panel - as the chair or secretary may from their link -
// which writes the results onto the interviews. Closed: the oral interview
// report is printed for the panel to sign, and EXCO's signed approval of it
// attached - the merit list waits for that.

const ROLE_RANK = { HR_Officer: 1, Senior_HR_Officer: 2, Principal_HR_Officer: 3, Manager: 4, Director: 5 };
const NOMINATION_TEXT = { Draft: 'Not yet sent to the DHRA.', Submitted: 'With the DHRA for approval.', Approved: 'Approved by the DHRA.', Returned: 'Returned by the DHRA.' };
const STAGE_TEXT = { Setup: 'Setting up', Scoring: 'Scoring', Closed: 'Closed' };
const when = (d) => (d ? new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'Time to be confirmed');
const cell = { padding: '8px 10px', borderBottom: '1px solid var(--color-border)', textAlign: 'left', verticalAlign: 'top', fontSize: 13 };

export function SheetEditor({ criteria, assessments, editable, onSave, busy }) {
  const [rows, setRows] = useState(criteria);
  const [parts, setParts] = useState(assessments || []);
  useEffect(() => { setRows(criteria); setParts(assessments || []); }, [criteria, assessments]);
  const { total, ok } = sheetTotal(rows);
  const partsProblem = assessmentsProblem(parts);
  const setPart = (i, patch) => setParts(parts.map((a, j) => (j === i ? { ...a, ...patch } : a)));
  const set = (i, patch) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const over = editable ? overTotalAt(rows) : null;
  return (
    <div style={{ marginBottom: 16 }}>
      <span style={sectionLabel}>Score sheet</span>
      <p style={{ ...hintText, marginTop: 0 }}>
        Each panelist marks each candidate on these criteria; the marks add up to {TOTAL_MARKS}. A candidate&apos;s oral interview score is the average of
        the panelists&apos; totals. The secretary prepares the sheet and locks it before scoring opens (HR can too).
      </p>
      {rows.map((r, i) => {
        const tooMany = over?.index === i;
        const messageId = `sheet-over-${i}`;
        return (
          <div key={r.id || i} style={{ marginBottom: 6 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <input aria-label={`Criterion ${i + 1}`} value={r.label} maxLength={600} disabled={!editable} onChange={(e) => set(i, { label: e.target.value })}
                style={{ ...inputStyle, flex: '1 1 280px', minWidth: 0 }} />
              <input aria-label={`Marks for criterion ${i + 1}`} type="number" min={1} max={TOTAL_MARKS} value={r.maxMarks} disabled={!editable}
                aria-invalid={tooMany || undefined} aria-describedby={tooMany ? messageId : undefined}
                onChange={(e) => set(i, { maxMarks: e.target.value === '' ? '' : Number(e.target.value) })}
                style={{ ...inputStyle, width: 80, ...(tooMany ? { border: '1px solid var(--color-danger)', boxShadow: '0 0 0 1px var(--color-danger)' } : {}) }} />
              <span style={hintText}>marks</span>
              {editable && rows.length > 1 && (
                <button type="button" aria-label={`Remove criterion ${i + 1}`} style={{ ...chipStyle(false), color: 'var(--color-danger)' }} onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 size={12} /></button>
              )}
            </div>
            {tooMany && (
              <span id={messageId} aria-live="polite" style={{ display: 'block', marginTop: 3, fontSize: 12.5, color: 'var(--color-danger)' }}>
                The marks go over {TOTAL_MARKS} here: up to this criterion they add up to {over.total}.
                {over.allowed > 0 ? ` Give it ${over.allowed} marks or fewer, or lower another criterion.` : ` The criteria above already use all ${TOTAL_MARKS} marks - lower one of them or remove this one.`}
              </span>
            )}
          </div>
        );
      })}
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', margin: '8px 0' }}>
        {editable && <button type="button" style={chipStyle(false)} onClick={() => setRows([...rows, { label: '', maxMarks: '' }])}><Plus size={12} /> Add criterion</button>}
        <strong style={{ fontSize: 13, color: ok ? 'var(--color-accent)' : 'var(--color-danger)' }}>Total {total} / {TOTAL_MARKS}</strong>
      </div>
      <span style={{ ...sectionLabel, marginTop: 14 }}>Other assessments</span>
      <p style={{ ...hintText, marginTop: 0 }}>
        Assessments besides the oral interview - a psychometric test, a practical, a competency assessment - each counting for a share of the final mark,
        at most {MAX_COMPETENCY_WEIGHT}% together; the oral interview has the rest. The secretary enters each candidate&apos;s mark out of 100 with the signed result sheet.
      </p>
      {parts.map((a, i) => (
        <div key={a.id || `new-${i}`} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 6 }}>
          <input aria-label={`Assessment ${i + 1}`} value={a.label} maxLength={120} disabled={!editable} placeholder="e.g. Psychometric test"
            onChange={(e) => setPart(i, { label: e.target.value })} style={{ ...inputStyle, flex: '1 1 240px', minWidth: 0 }} />
          <input aria-label={`Share of the final mark for assessment ${i + 1}`} type="number" min={1} max={MAX_COMPETENCY_WEIGHT} value={a.weight} disabled={!editable}
            onChange={(e) => setPart(i, { weight: e.target.value === '' ? '' : Number(e.target.value) })} style={{ ...inputStyle, width: 80 }} />
          <span style={hintText}>% of the final mark</span>
          {editable && (
            <button type="button" aria-label={`Remove assessment ${i + 1}`} style={{ ...chipStyle(false), color: 'var(--color-danger)' }} onClick={() => setParts(parts.filter((_, j) => j !== i))}><Trash2 size={12} /></button>
          )}
        </div>
      ))}
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', margin: '6px 0' }}>
        {editable && parts.length < MAX_ASSESSMENTS && (
          <button type="button" style={chipStyle(false)} onClick={() => setParts([...parts, { label: '', weight: '' }])}><Plus size={12} /> Add assessment</button>
        )}
        <span style={{ fontSize: 13, color: partsProblem ? 'var(--color-danger)' : undefined }} aria-live="polite">{partsProblem || finalScoreLine(parts)}</span>
      </div>
      {editable && (
        <Button style={{ marginTop: 10 }} variant="secondary" onClick={() => onSave(rows, parts)} disabled={!ok || Boolean(partsProblem) || rows.some((r) => !String(r.label).trim())} loading={busy}>
          Save score sheet
        </Button>
      )}
    </div>
  );
}

function Panelists({ panel, editable, canManage, busy, onAdd, onRemove, onChair, onSecretary, onReissue, internalDomains }) {
  return (
    <div style={{ marginBottom: 16 }}>
      <span style={sectionLabel}>Panel</span>
      <p style={{ ...hintText, marginTop: 0 }}>
        Anyone at UCAA - but not an applicant for this vacancy; someone from outside UCAA only as a special case, with the reason. At least three panelists
        score - on paper: the secretary enters each panelist's marks from the signed sheets, and each panelist confirms theirs on their link. The secretary prepares and locks the score sheet, and with the chair can close the panel from their link. The chair opens scoring. Once the DHRA approves the panel, the chair and secretary get their links. The secretary can only be changed before scoring opens. UCAA staff sign in with Microsoft, others with a code emailed to them.
      </p>
      {panel.panelists.map((p) => (
        <div key={p.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 0', borderTop: '1px solid var(--color-border)', flexWrap: 'wrap' }}>
          <span style={{ flex: '1 1 220px', minWidth: 0 }}>
            <strong>{p.name}</strong> {p.isChair && <span style={{ ...hintText, color: 'var(--color-gold-dark)' }}><Crown size={12} /> chair</span>}
            {p.isSecretary && <span style={{ ...hintText, color: 'var(--color-primary)' }}><PenLine size={12} /> secretary</span>}
            <span style={{ display: 'block', ...hintText }}>{[p.title, p.email].filter(Boolean).join(' · ')}</span>
            {p.externalReason && <span style={{ display: 'block', ...hintText }}><strong>From outside UCAA:</strong> {p.externalReason}</span>}
            {p.tookOverFrom && <span style={{ display: 'block', ...hintText }}>Took over from {p.tookOverFrom}</span>}
          </span>
          {panel.status !== 'Setup' && (!p.isSecretary || p.scored > 0) && (
            <span style={hintText}>
              {p.scored} scored
              {panel.status === 'Scoring' && !p.isSecretary && (p.marksQuery
                ? <span style={{ display: 'block', color: 'var(--color-danger)' }}>Says their marks are wrong: &quot;{p.marksQuery}&quot;</span>
                : <span style={{ display: 'block' }}>{p.marksConfirmedAt ? `Confirmed their marks ${showDate(p.marksConfirmedAt)}` : 'Marks not confirmed yet'}</span>)}
            </span>
          )}
          {canManage && panel.status !== 'Closed' && !p.isChair && (panel.status === 'Setup' || !p.isSecretary) && <button type="button" style={chipStyle(false)} onClick={() => onChair(p)} disabled={busy}><Crown size={12} /> Make chair</button>}
          {canManage && panel.status === 'Setup' && !p.isChair && (
            <button type="button" style={chipStyle(false)} onClick={() => onSecretary(p, !p.isSecretary)} disabled={busy}><PenLine size={12} /> {p.isSecretary ? 'Not secretary' : 'Make secretary'}</button>
          )}
          {canManage && panel.status === 'Scoring' && <button type="button" style={chipStyle(false)} onClick={() => onReissue(p)} disabled={busy}><Link2 size={12} /> New link</button>}
          {editable && <button type="button" style={{ ...chipStyle(false), color: 'var(--color-danger)' }} onClick={() => onRemove(p)} disabled={busy}><Trash2 size={12} /> Remove</button>}
        </div>
      ))}
      {panel.panelists.length === 0 && <p style={hintText}>No panelists yet.</p>}
      {editable && <AddMemberForm onAdd={onAdd} busy={busy} internalDomains={internalDomains} noun="panelist" withTitle />}
    </div>
  );
}

function Nomination({ panel, canEdit, isDhra, busy, onSubmit, onApprove, onReturn }) {
  const s = panel.nominationStatus;
  const tone = s === 'Approved' ? 'var(--color-accent)' : s === 'Returned' ? 'var(--color-danger)' : s === 'Submitted' ? 'var(--color-warning)' : 'var(--color-border)';
  return (
    <div style={{ borderStyle: 'solid', borderColor: tone, borderWidth: '1px 1px 1px 4px', borderRadius: 'var(--radius-sm)', padding: '10px 12px', margin: '12px 0' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <ShieldCheck size={16} /> <strong>Panel approval</strong> <span style={{ fontSize: 13 }}>{NOMINATION_TEXT[s]}</span>
      </div>
      <div style={{ ...hintText, marginTop: 4 }}>
        {panel.nominationSubmittedAt && `Submitted ${when(panel.nominationSubmittedAt)}${panel.nominationSubmittedBy ? ` by ${panel.nominationSubmittedBy.name}` : ''}. `}
        {panel.nominationDecidedAt && `${s === 'Returned' ? 'Returned' : 'Approved'} ${when(panel.nominationDecidedAt)}${panel.nominationDecidedBy ? ` by ${panel.nominationDecidedBy.name}` : ''}.`}
        {s === 'Submitted' && panel.nominationSubmittedByYou && (isDhra ? ' You submitted it, so another Director approves or returns it.' : ' The DHRA approves or returns it - it is in their Inbox.')}
        {s === 'Submitted' && !panel.nominationSubmittedByYou && (isDhra ? ' You can change the panel below before approving - every change is recorded.' : ' The panel can\'t be changed while it is with the DHRA.')}
        {s === 'Approved' && ' Changing the panel now sends it back for approval.'}
      </div>
      {s === 'Returned' && panel.nominationReturnReason && <div style={{ fontSize: 13, marginTop: 4 }}><strong>DHRA&apos;s reason:</strong> {panel.nominationReturnReason}</div>}
      <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
        {canEdit && ['Draft', 'Returned'].includes(s) && <Button onClick={onSubmit} loading={busy}><Send size={14} /> Submit to the DHRA for approval</Button>}
        {isDhra && s === 'Submitted' && !panel.nominationSubmittedByYou && (
          <>
            <Button onClick={onApprove} loading={busy}><ShieldCheck size={14} /> Approve panel</Button>
            <Button variant="ghost" onClick={onReturn} disabled={busy}><Undo2 size={14} /> Return to HR</Button>
          </>
        )}
      </div>
    </div>
  );
}

// One candidate's mark for one of the other assessments, with the signed
// result sheet (required the first time). HR's table and the secretary's
// link (InterviewPanelAccess) both use it, each with its own client and address.
export function AssessmentEntry({ candidateName, assessment, mark, sheet, url, client, onSaved, reportError }) {
  const [open, setOpen] = useState(false);
  const [score, setScore] = useState(mark ?? '');
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setBusy(true); setError('');
    const body = new FormData();
    body.append('score', String(score));
    if (file) body.append('sheet', file);
    try {
      await client.put(url, body);
      setOpen(false); setFile(null);
      await onSaved();
    } catch (err) {
      setError(reportError(err, `Could not save the ${assessment.label} mark`));
    } finally {
      setBusy(false);
    }
  };
  if (!open) {
    return (
      <span>
        {mark != null ? <strong>{formatScore(mark)}</strong> : <span style={{ color: 'var(--color-danger)' }}>Not entered</span>}
        {sheet?.sheetUrl && <> · <DocumentLink url={sheet.sheetUrl} name={sheet.sheetName || `${assessment.label} sheet`}>sheet</DocumentLink></>}
        {!sheet?.sheetUrl && sheet?.sheetName && <span style={hintText}> · sheet on file</span>}
        {sheet?.by && <span style={{ display: 'block', ...hintText }}>by {sheet.by}</span>}
        {' '}<button type="button" style={chipStyle(false)} onClick={() => { setScore(mark ?? ''); setOpen(true); }} aria-label={`${mark != null ? 'Change' : 'Enter'} ${assessment.label} for ${candidateName}`}>{mark != null ? 'Change' : 'Enter'}</button>
      </span>
    );
  }
  return (
    <div style={{ display: 'grid', gap: 6, minWidth: 220 }}>
      <Alert type="error" message={error} />
      <input aria-label={`${assessment.label} mark for ${candidateName}`} type="number" min={0} max={100} step={0.1} value={score} onChange={(e) => setScore(e.target.value)} style={{ ...inputStyle, width: 100 }} />
      <input type="file" accept=".pdf,.jpg,.jpeg,.png" aria-label={`Signed ${assessment.label} result sheet for ${candidateName}`} onChange={(e) => setFile(e.target.files?.[0] || null)} style={{ fontSize: 12 }} />
      <span style={hintText}>{sheet?.sheetName ? 'A new sheet replaces the one on file.' : 'Attach the signed result sheet.'}</span>
      <div style={{ display: 'flex', gap: 6 }}>
        <Button onClick={save} loading={busy} disabled={score === '' || (!file && !sheet?.sheetName)} style={{ padding: '4px 12px' }}>Save</Button>
        <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy} style={{ padding: '4px 12px' }}>Cancel</Button>
      </div>
    </div>
  );
}

function ResultsTable({ panel, base, canRecord, onSaved, reportError }) {
  // HR enters a panelist's oral marks from the signed sheets when the secretary can't (31 Dec 2026).
  const [entryFor, setEntryFor] = useState(null);
  const rows = [...panel.rounds].sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999) || new Date(a.scheduledDate) - new Date(b.scheduledDate));
  const assessments = panel.assessments || [];
  const share = assessments.reduce((sum, a) => sum + a.weight, 0);
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ borderCollapse: 'collapse', width: '100%' }}>
        <thead>
          <tr>
            {['#', 'Candidate', 'Panel', assessments.length ? `Oral (${100 - share}%)` : 'Oral', ...assessments.map((a) => `${a.label} (${a.weight}%)`), 'Final', 'Result'].map((h) => <th key={h} style={{ ...cell, fontWeight: 600 }}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={6 + assessments.length} style={{ ...cell, color: 'var(--color-text-muted)' }}>No interviews booked yet. Interviews booked for this vacancy are scored by the panel.</td></tr>}
          {rows.map((r) => {
            const pending = r.final ?? (r.oral != null ? finalScore(r.oral, r.assessmentMarks, assessments) : null);
            const entering = canRecord && panel.status === 'Scoring' && (r.roundStatus === 'Scheduled' || (panel.reopenedAt && r.roundStatus === 'Completed'));
            return (
              <React.Fragment key={r.roundId}>
              <tr>
                <td style={cell}>{r.rank ?? '-'}</td>
                <td style={cell}>
                  <strong>{r.candidateName}</strong>
                  <span style={{ display: 'block', ...hintText }}>{when(r.scheduledDate)}</span>
                </td>
                <td style={cell}>
                  {r.panelDone ? (
                    <>
                      {r.scores.map((s) => <span key={s.name} style={{ display: 'block' }}>{s.name}: {formatScore(s.total)}</span>)}
                      {r.stoodDown.map((s) => <span key={s.name} style={{ display: 'block', ...hintText }}>{s.name}: stood down ({s.reason})</span>)}
                    </>
                  ) : (
                    <span style={hintText}>{r.counted} of {panel.panelists.filter((p) => !p.isSecretary).length} entered{r.submitted.length ? ` (${r.submitted.join(', ')})` : ''}</span>
                  )}
                  {r.scoreSheetUrl && <span style={{ display: 'block' }}><DocumentLink url={r.scoreSheetUrl} name={r.scoreSheetName || 'Signed score sheets'}>signed sheets</DocumentLink></span>}
                  {entering && r.entries && (
                    <button type="button" style={{ ...chipStyle(false), marginTop: 4 }} onClick={() => setEntryFor(entryFor === r.roundId ? null : r.roundId)}
                      aria-label={`Enter the panelists' marks for ${r.candidateName}`}>
                      {entryFor === r.roundId ? 'Hide' : 'Enter marks'}
                    </button>
                  )}
                </td>
                <td style={cell}>
                  {formatScore(r.oral)}
                </td>
                {assessments.map((a) => (
                  <td key={a.id} style={cell}>
                    {entering
                      ? <AssessmentEntry candidateName={r.candidateName} assessment={a} mark={r.assessmentMarks?.[a.id]} sheet={r.assessmentSheets?.[a.id]}
                        url={`${base}/rounds/${r.roundId}/assessments/${a.id}`} client={staffClient} onSaved={onSaved} reportError={reportError} />
                      : <>
                        {formatScore(r.assessmentMarks?.[a.id])}
                        {r.assessmentSheets?.[a.id]?.sheetUrl && <> · <DocumentLink url={r.assessmentSheets[a.id].sheetUrl} name={r.assessmentSheets[a.id].sheetName || `${a.label} sheet`}>sheet</DocumentLink></>}
                      </>}
                  </td>
                ))}
                <td style={{ ...cell, fontWeight: 600 }}>{formatScore(pending)}</td>
                <td style={cell}>
                  {panel.status === 'Closed'
                    ? (r.recommendation === 'Shortlist' ? <span style={{ color: 'var(--color-accent)' }}>Passed</span> : <span style={{ color: 'var(--color-danger)' }}>Not successful</span>)
                    : pending != null ? (pending >= 70 ? 'Passing' : 'Below 70') : '-'}
                </td>
              </tr>
              {entering && entryFor === r.roundId && r.entries && (
                <tr>
                  <td colSpan={6 + assessments.length} style={{ ...cell, background: 'var(--color-bg-subtle, #f7f7f7)' }}>
                    <PanelistMarksEntry candidateName={r.candidateName} criteria={panel.criteria} entries={r.entries}
                      sheetName={r.scoreSheetName} sheetUrl={r.scoreSheetUrl}
                      urlFor={(panelistId) => `${base}/rounds/${r.roundId}/panelists/${panelistId}/marks`}
                      client={staffClient} onSaved={onSaved} reportError={reportError} />
                  </td>
                </tr>
              )}
              </React.Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ExcoReport({ panel, base, vacancyId, canRecord, onChanged, reportError }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Who the panel passed, in its order - what EXCO may strike off or reorder.
  const passed = panel.rounds
    .filter((r) => r.recommendation === 'Shortlist' && r.applicationStatus === 'Interviewed')
    .sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999))
    .map((r) => ({ applicationId: r.applicationId, candidateName: r.candidateName }));
  const record = async (body) => {
    setBusy(true); setError('');
    try {
      await staffClient.post(`${base}/exco-decision`, body);
      await onChanged();
      return true;
    } catch (err) {
      setError(reportError(err, 'Could not record EXCO\u2019s decision'));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    <div style={{ marginTop: 16, paddingTop: 12, borderTop: '1px solid var(--color-border)' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
        <strong>Oral interview report</strong>
        <ReportButton url={`/api/documents/vacancies/${vacancyId}/interview-report`} title="Oral interview report">Open the report</ReportButton>
      </div>
      <Alert type="error" message={error} />
      {panel.excoDocumentUrl ? (
        <p style={{ fontSize: 13 }}>
          <ShieldCheck size={14} color="var(--color-accent)" /> EXCO approved the report:{' '}
          <DocumentLink url={panel.excoDocumentUrl} name={panel.excoDocumentName} style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}><FileText size={13} /> {panel.excoDocumentName}</DocumentLink>
          {panel.excoReference && <> · {panel.excoReference}</>}
          {panel.excoApprovedOn && <> · approved {showDate(panel.excoApprovedOn)}</>}
          {panel.excoUploadedBy && <span style={{ display: 'block', ...hintText }}>Recorded by {panel.excoUploadedBy.name} on {showDate(panel.excoUploadedAt)}. The merit list can now be proposed.</span>}
        </p>
      ) : canRecord ? (
        <>
          <p style={{ ...hintText, fontSize: 13 }}>The panel signs the report on their links once the panel closes. Send EXCO the final report (the Word copy, signed outside the system), then record EXCO&apos;s decision with that report and, when you have it, the EXCO minute. The merit list waits for its approval.</p>
          <ExcoDecisionForm report="Interview" candidates={passed} allowReorder nextSteps={['ReopenPanel', 'EndRecruitment']} onSubmit={record} busy={busy} />
        </>
      ) : <p style={hintText}>An HR officer records EXCO&apos;s decision on the report.</p>}
      <ExcoDecisionHistory decisions={panel.excoDecisions} canAttach={canRecord} onChanged={onChanged} />
    </div>
  );
}

// onPanel(panel | null) tells the page around it where the panel stands.
export default function InterviewPanel({ vacancy, staffRole, onChanged, onPanel }) {
  const confirm = useConfirm();
  const reportError = useReportError();
  const rank = ROLE_RANK[staffRole] || 0;
  const canEdit = rank >= ROLE_RANK.Senior_HR_Officer;
  const canRecord = rank >= ROLE_RANK.HR_Officer;
  const isDhra = rank >= ROLE_RANK.Director;
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [links, setLinks] = useState([]);
  const [returning, setReturning] = useState(false);

  const base = `/api/interview-panels/vacancies/${vacancy.id}`;
  const load = useCallback(() => staffClient.get(base).then((res) => setData(res.data))
    .catch((err) => setError(err.response?.data?.error || 'Could not load the interview panel')), [base]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (data) onPanel?.(data.panel || null); }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  // Panelists' scores arrive while HR watches.
  useDashboardEvents(useCallback((event, payload) => {
    if (event === 'InterviewPanelUpdated' && payload?.vacancyId === vacancy.id) load();
  }, [load, vacancy.id]));

  const run = async (request, success) => {
    setBusy(true); setError(''); setMessage('');
    try {
      const res = await request();
      if (res?.data?.panel !== undefined) setData(res.data); else await load();
      if (success) setMessage(typeof success === 'function' ? success(res.data) : success);
      onChanged?.();
      return res?.data || true;
    } catch (err) {
      setError(reportError(err, 'That did not work - please try again'));
      return null;
    } finally {
      setBusy(false);
    }
  };

  if (!data) return error ? <Alert type="error" message={error} /> : <LoadingState label="Loading the interview panel..." />;
  const { panel } = data;

  if (!panel) {
    return (
      <Card accent="var(--color-primary)">
        <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <ClipboardList size={22} color="var(--color-primary)" />
          <div style={{ flex: 1, minWidth: 240 }}>
            <strong>Interview panel</strong>
            <p style={{ ...hintText, fontSize: 13 }}>
              The panel scores each candidate in the system on a score sheet out of {TOTAL_MARKS}, instead of on paper. The scores are averaged, combined with
              any other assessments (a psychometric test, a practical, ...), and {data.passMark} passes; the oral interview report, with its proposed merit list, is generated from them.
            </p>
            {!data.excoShortlistDecided && (
              <p style={{ ...hintText, fontSize: 13 }}>
                The panel is set up once EXCO’s decision on the interview shortlist has been recorded above. Interviews are booked once the DHRA has approved the panel.
              </p>
            )}
          </div>
          {canEdit && data.excoShortlistDecided && <Button onClick={() => run(() => staffClient.post(base), 'Interview panel set up - add the panelists and submit the panel to the DHRA.')} loading={busy}><ClipboardList size={16} /> Set up interview panel</Button>}
        </div>
        <Alert type="error" message={error} />
      </Card>
    );
  }

  const setup = panel.status === 'Setup';
  const editable = canEdit && setup && (panel.nominationStatus !== 'Submitted' || (isDhra && !panel.nominationSubmittedByYou));
  const addPanelist = async (form) => Boolean(await run(() => staffClient.post(`${base}/panelists`, form), `${form.name} added.`));
  const removePanelist = async (p) => {
    if (await confirm(`Remove ${p.name} from the panel?`, { title: 'Remove panelist', confirmLabel: 'Remove', danger: true })) run(() => staffClient.delete(`${base}/panelists/${p.id}`));
  };
  const reissue = async (p) => {
    if (!(await confirm(`Send ${p.name} a new link? Their current link stops working.`, { title: 'New link', confirmLabel: 'Send new link' }))) return;
    const result = await run(() => staffClient.post(`${base}/panelists/${p.id}/link`), (d) => (d.emailed ? `New link emailed to ${p.name}.` : `Couldn't email ${p.name} - share the link below.`));
    if (result && !result.emailed) setLinks([{ name: p.name, url: result.url }]);
  };
  const openScoring = async () => {
    if (!(await confirm('Open scoring? The booked interviews are given to the panel, and every panelist is emailed their private link.', { title: 'Open scoring', confirmLabel: 'Open scoring' }))) return;
    const result = await run(() => staffClient.post(`${base}/open`), (d) => `Scoring is open for ${d.interviews} booked interview${d.interviews === 1 ? '' : 's'}.`);
    if (result?.links) setLinks(result.links.filter((l) => !l.emailed));
  };
  const closePanel = async (force = false) => {
    if (!force && !(await confirm('Close the panel? Each candidate\'s final score and result are written onto their interview: 70 or more goes to the merit list, below 70 is not successful. Candidates below 70 are told once EXCO approves the interview report.', { title: 'Close the interview panel', confirmLabel: 'Close panel' }))) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const res = await staffClient.post(`${base}/close`, { force });
      setData(res.data);
      setMessage('The panel has closed and the results are on the interviews. The report has gone to the panel to sign; open it for EXCO.');
      onChanged?.();
    } catch (err) {
      if (err.response?.data?.code === 'SCORES_NOT_SUBMITTED') {
        setBusy(false);
        if (await confirm(`${err.response.data.error}. Close the panel anyway?`, { title: 'Marks not submitted', confirmLabel: 'Close panel', danger: true })) closePanel(true);
        return;
      }
      // Panelists who haven't confirmed the marks entered for them (31 Dec 2026): HR may close anyway.
      if (err.response?.data?.code === 'MARKS_NOT_CONFIRMED') {
        setBusy(false);
        if (await confirm(`${err.response.data.error} Close the panel anyway?`, { title: 'Marks not confirmed', confirmLabel: 'Close panel', danger: true })) closePanel(true);
        return;
      }
      setError(reportError(err, 'Could not close the panel'));
    } finally {
      setBusy(false);
    }
  };
  const sheetSection = (
    <SheetSection noun="score sheet" who="panel" lockedAt={panel.sheetLockedAt} lockedBy={panel.sheetLockedBy} canTakeOver={canEdit && setup}>
      <SheetEditor criteria={panel.criteria} assessments={panel.assessments} editable={canEdit && setup && !panel.sheetLockedAt} busy={busy}
        onSave={(criteria, assessments) => run(() => staffClient.patch(base, { criteria, assessments }), 'Score sheet saved.')} />
      {setup && (
        <SheetLock lockedAt={panel.sheetLockedAt} lockedBy={panel.sheetLockedBy} noun="score sheet" busy={busy}
          onLock={canEdit ? () => run(() => staffClient.post(`${base}/sheet/lock`), 'Score sheet locked.') : null}
          onUnlock={canEdit ? () => run(() => staffClient.delete(`${base}/sheet/lock`), 'Score sheet unlocked - it can be changed again.') : null} />
      )}
    </SheetSection>
  );
  const b = panel.blockers;
  const blockers = b ? [
    b.notScored.length && `Not scored yet: ${b.notScored.join(', ')} - or mark the interview as a no-show, or cancel it.`,
    b.tooFew.length && `Scored by fewer than two panelists: ${b.tooFew.join(', ')}.`,
    b.assessments?.length && `Assessment marks still to enter: ${b.assessments.join('; ')}.`
  ].filter(Boolean) : [];
  // Not a bar for HR, who may close over them - but said first.
  const unconfirmed = b ? [
    b.unconfirmed?.length && `Still to confirm the marks entered for them: ${b.unconfirmed.join(', ')}.`,
    b.queried?.length && `Say something is wrong with their marks: ${b.queried.join('; ')}.`
  ].filter(Boolean) : [];

  return (
    <Card accent={panel.status === 'Closed' ? 'var(--color-accent)' : 'var(--color-primary)'}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
        <ClipboardList size={20} color="var(--color-primary)" />
        <strong style={{ flex: 1 }}>Interview panel · {STAGE_TEXT[panel.status]}</strong>
        {panel.status !== 'Setup' && <span style={hintText}><Lock size={12} /> Score sheet locked</span>}
      </div>
      <Alert type="error" message={error} />
      <Alert type="success" message={message} />
      {panel.reopenedAt && panel.status === 'Scoring' && (
        <Alert type="warning" message={`EXCO sent the interview report back for the panel to review its scores: "${panel.reopenReason || ''}". The panelists can change their marks, with reasons; close the panel again when the review is done.`} />
      )}
      {links.length > 0 && (
        <Alert type="warning" message={<>Couldn&apos;t email {links.map((l) => l.name).join(', ')}. Share {links.length === 1 ? 'this link' : 'these links'} another way:{links.map((l) => <span key={l.name} style={{ display: 'block', wordBreak: 'break-all' }}>{l.name}: {l.url}</span>)}</>} />
      )}

      {/* 16 Dec 2026: the panelists and the DHRA's approval first; the score
          sheet is the panel's to prepare, folded below for HR to step in. */}
      <Panelists panel={panel} editable={editable} canManage={setup ? editable : canEdit} busy={busy} internalDomains={data.internalDomains}
        onAdd={addPanelist} onRemove={removePanelist} onReissue={reissue}
        onChair={(p) => run(() => staffClient.patch(`${base}/panelists/${p.id}`, { isChair: true }), `${p.name} now chairs the panel.`)}
        onSecretary={(p, on) => run(() => staffClient.patch(`${base}/panelists/${p.id}`, { isSecretary: on }), on ? `${p.name} is now the panel secretary.` : `${p.name} is no longer the secretary.`)} />
      <SeatHandovers kind="Interview" noun="panelist" seats={panel.panelists} former={panel.formerPanelists} handovers={panel.handovers}
        staffRole={staffRole} internalDomains={data.internalDomains} open={panel.nominationStatus === 'Approved' && panel.status !== 'Closed'}
        onChanged={() => { load(); onChanged?.(); }} />

      {!setup && sheetSection}

      {setup && (
        <>
          <Nomination panel={panel} canEdit={canEdit} isDhra={isDhra} busy={busy}
            onSubmit={async () => {
              if (await confirm('Send the panel to the DHRA for approval? HR can\'t change it while it is with them.', { title: 'Submit for approval', confirmLabel: 'Submit' })) {
                run(() => staffClient.post(`${base}/nomination/submit`), 'Sent to the DHRA for approval.');
              }
            }}
            onApprove={async () => {
              if (await confirm('Approve this interview panel? The chair and the secretary get their links: the secretary locks the score sheet, and the chair then opens scoring.', { title: 'Approve panel', confirmLabel: 'Approve' })) {
                run(() => staffClient.post(`${base}/nomination/approve`), 'Panel approved.');
              }
            }}
            onReturn={() => setReturning(true)} />
          {sheetSection}
          {canEdit && panel.nominationStatus === 'Approved' && (
            <>
              <p style={{ ...hintText, marginTop: 0 }}>The chair opens scoring from their link once the score sheet is locked; you can open it here too.</p>
              <Button onClick={openScoring} loading={busy} disabled={!panel.sheetLockedAt}>Open scoring</Button>
              {!panel.sheetLockedAt && <span style={{ ...hintText, marginLeft: 8 }}>Lock the score sheet first.</span>}
            </>
          )}
          {returning && (
            <ReasonDialog title="Return the panel to HR" intro="HR will see your reason and can change the panel and submit it again." confirmLabel="Return"
              onClose={() => setReturning(false)}
              onSubmit={async (reason) => {
                const res = await staffClient.post(`${base}/nomination/return`, { reason });
                setData(res.data); setReturning(false); setMessage('Panel returned to HR.'); onChanged?.();
              }} />
          )}
        </>
      )}

      {panel.status !== 'Setup' && (
        <>
          <span style={sectionLabel}>Candidates</span>
          <p style={{ ...hintText, marginTop: 0 }}>
            Panelists score on paper; the secretary enters each panelist&apos;s marks from the signed sheets (or you can, with &quot;Enter marks&quot;), at any time - the booked time doesn&apos;t matter - and each panelist confirms theirs on their link.
          </p>
          <ResultsTable panel={panel} base={base} canRecord={canRecord} onSaved={load} reportError={reportError} />
        </>
      )}

      {panel.status === 'Scoring' && (
        <div style={{ marginTop: 16 }}>
          {blockers.length > 0 && <Alert type="info" message={<>Before the panel can close:<ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{blockers.map((t) => <li key={t}>{t}</li>)}</ul></>} />}
          {blockers.length === 0 && unconfirmed.length > 0 && <Alert type="warning" message={<>Panelists&apos; marks:<ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{unconfirmed.map((t) => <li key={t}>{t}</li>)}</ul></>} />}
          {canEdit && <Button onClick={() => closePanel(false)} disabled={blockers.length > 0} loading={busy}>Close the panel and record the results</Button>}
        </div>
      )}

      {panel.status === 'Closed' && (
        <ExcoReport panel={panel} base={base} vacancyId={vacancy.id} canRecord={canRecord} onChanged={async () => { await load(); onChanged?.(); }} reportError={reportError} />
      )}
    </Card>
  );
}
