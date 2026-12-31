import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Filter, Plus, Trash2, PenLine, Send, Link2, Upload, Lock, UserPlus } from 'lucide-react';
import staffClient from '../models/staffApiClient';
import { useDashboardEvents } from '../models/dashboardSocket';
import Card from './Card';
import Button from './Button';
import Alert from './Alert';
import TextField from './TextField';
import TextArea from './TextArea';
import StatusBadge from './StatusBadge';
import DocumentLink from './DocumentLink';
import ExcoDecisionForm, { ExcoDecisionHistory } from './ExcoDecisionForm';
import { useConfirm } from './ConfirmDialog';
import { useReportError } from './ErrorDialog';
import { inputStyle, sectionLabel, hintText, chipStyle } from './interviews/formStyles';
import { ReportButton } from './ReportViewer';
import SeatHandovers from './SeatHandovers';
import { showDateTime } from '../utils/dates';
import { KIND_LABELS, RECORDER_LABELS, STATUS_LABELS, stageProblem, readMark, resultText } from '../utils/selectionStages';

// Cut-off stages (15 Dec 2026; backend selectionStageController.js): a
// written test, a practical, a medical, ... between EXCO's approval of the
// interview shortlist and the interviews. Each stage: set up (scored out of
// 100 or fit / unfit; results from a panel on their links or from HR off the
// signed sheet; a pass mark or the top N), the candidates invited with the
// date and venue, the results recorded, the stage closed, its report printed
// for EXCO, and EXCO's decision recorded - those who failed or were struck
// off are rejected (thanked once the job is closed), and the next stage (or
// the interviews) follows. One at a time, in order.

const ROLE_RANK = { HR_Officer: 1, Senior_HR_Officer: 2, Principal_HR_Officer: 3, Manager: 4, Director: 5 };
const BLANK = { name: '', kind: 'Scored', recordedBy: 'HR', rule: 'PassMark', passMark: '50', topN: '' };
const STATUS_COLORS = { Setup: 'Pending', Recording: 'Scheduled', Closed: 'PendingApproval', Decided: 'Approved' };

function Choice({ label, value, options, onChange, name }) {
  return (
    <div role="radiogroup" aria-label={label} style={{ marginBottom: 12 }}>
      <span style={{ ...hintText, display: 'block', marginBottom: 4 }}>{label}</span>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {options.map(([v, text]) => (
          <label key={v} style={{ ...chipStyle(value === v), display: 'inline-flex', gap: 6, alignItems: 'center', cursor: 'pointer', fontSize: 13 }}>
            <input type="radio" name={name} checked={value === v} onChange={() => onChange(v)} /> {text}
          </label>
        ))}
      </div>
    </div>
  );
}

/** Add or change a stage's set-up. */
export function StageForm({ initial, onSave, onCancel, busy }) {
  const [form, setForm] = useState({ ...BLANK, ...initial, passMark: String(initial?.passMark ?? BLANK.passMark), topN: String(initial?.topN ?? '') });
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const problem = stageProblem(form);
  const id = initial?.id || 'new';
  const submit = (e) => {
    e.preventDefault();
    if (problem) return;
    onSave({
      name: form.name.trim(), kind: form.kind, recordedBy: form.recordedBy,
      ...(form.kind === 'Scored' ? { rule: form.rule, passMark: form.rule === 'PassMark' ? Number(form.passMark) : undefined, topN: form.rule === 'TopN' ? Number(form.topN) : undefined } : {})
    });
  };
  return (
    <form onSubmit={submit} style={{ marginTop: 12, padding: '12px 12px 4px', border: '1px dashed var(--color-border)', borderRadius: 'var(--radius-sm)' }}>
      <TextField label="Stage" required value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Written test, Practical, Medical" />
      <Choice label="Results" name={`kind-${id}`} value={form.kind} onChange={(kind) => set({ kind })} options={Object.entries(KIND_LABELS)} />
      <Choice label="Who records them" name={`rec-${id}`} value={form.recordedBy} onChange={(recordedBy) => set({ recordedBy })} options={Object.entries(RECORDER_LABELS)} />
      {form.kind === 'Scored' && (
        <>
          <Choice label="Who goes on" name={`rule-${id}`} value={form.rule} onChange={(rule) => set({ rule })}
            options={[['PassMark', 'Everyone at or above a pass mark'], ['TopN', 'The top N']]} />
          {form.rule === 'PassMark'
            ? <TextField label="Pass mark (out of 100)" type="number" required value={form.passMark} onChange={(e) => set({ passMark: e.target.value })} style={{ maxWidth: 200 }} />
            : <TextField label="How many go on" type="number" required value={form.topN} onChange={(e) => set({ topN: e.target.value })} style={{ maxWidth: 200 }}
              hint="Everyone tied at the line goes on too." />}
        </>
      )}
      <div style={{ display: 'flex', gap: 8, marginBottom: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Button type="submit" disabled={Boolean(problem)} loading={busy}>{initial?.id ? 'Save' : 'Add stage'}</Button>
        {onCancel && <Button variant="ghost" type="button" onClick={onCancel}>Cancel</Button>}
        {problem && <span style={hintText}>{problem}.</span>}
      </div>
    </form>
  );
}

function AssessorForm({ onAdd, busy }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    if (await onAdd({ name, email })) { setName(''); setEmail(''); }
  };
  return (
    <form onSubmit={submit} style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap', marginTop: 8 }}>
      <TextField label="Assessor's name" required value={name} onChange={(e) => setName(e.target.value)} format="name" style={{ marginBottom: 0 }} />
      <TextField label="Email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} style={{ marginBottom: 0 }} />
      <Button type="submit" variant="secondary" loading={busy} disabled={name.trim().length < 2 || !email.includes('@')}><UserPlus size={14} /> Add assessor</Button>
    </form>
  );
}

function InviteForm({ stage, poolCount, onInvite, busy }) {
  const [when, setWhen] = useState('');
  const [venue, setVenue] = useState('');
  const [instructions, setInstructions] = useState('');
  return (
    <div style={{ marginTop: 12 }}>
      <span style={sectionLabel}>Invite the candidates</span>
      <p style={hintText}>
        The {poolCount} candidate{poolCount === 1 ? '' : 's'} still in the running {poolCount === 1 ? 'is' : 'are'} told the date and venue
        {stage.recordedBy === 'Panel' ? ', and each assessor gets their link to record results' : ''}.
      </p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
        <TextField label="Date and time" type="datetime-local" required value={when} onChange={(e) => setWhen(e.target.value)} />
        <TextField label="Venue" required value={venue} onChange={(e) => setVenue(e.target.value)} placeholder="e.g. Training room, UCAA Head Office" />
      </div>
      <TextArea label="What candidates should bring or know (optional)" value={instructions} onChange={(e) => setInstructions(e.target.value)} />
      <Button onClick={() => onInvite({ scheduledAt: when, venue, instructions })} disabled={!when || venue.trim().length < 2} loading={busy}><Send size={14} /> Invite {poolCount} candidate{poolCount === 1 ? '' : 's'}</Button>
    </div>
  );
}

/** HR's entry of one candidate's result, from the signed sheet. */
function ResultEntry({ stage, row, onSave, busy }) {
  const [mark, setMark] = useState(row.mark ?? '');
  const [fit, setFit] = useState(row.fit);
  const [file, setFile] = useState(null);
  const fileRef = useRef(null);
  useEffect(() => { setMark(row.mark ?? ''); setFit(row.fit); setFile(null); if (fileRef.current) fileRef.current.value = ''; }, [row.mark, row.fit, row.sheetUrl]);
  const panel = stage.recordedBy === 'Panel';
  const save = async (absent) => {
    const body = new FormData();
    if (absent) body.append('absent', 'true');
    else if (stage.kind === 'FitUnfit') body.append('fit', String(fit));
    else body.append('mark', String(mark));
    if (file) body.append('sheet', file);
    await onSave(row, body);
  };
  if (panel) {
    return (
      <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
        <span style={hintText}>{row.submitted ?? 0} of {stage.assessors.length} submitted</span>
        {!row.absent && <Button variant="ghost" style={{ padding: '2px 8px' }} onClick={() => save(true)} loading={busy}>Absent</Button>}
      </span>
    );
  }
  const needSheet = !row.sheetUrl && !file;
  const ready = stage.kind === 'FitUnfit' ? fit != null : readMark(mark) != null;
  return (
    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
      {stage.kind === 'FitUnfit' ? (
        <select aria-label={`Fit or unfit: ${row.candidateName}`} value={fit == null ? '' : String(fit)} onChange={(e) => setFit(e.target.value === '' ? null : e.target.value === 'true')} style={{ ...inputStyle, width: 'auto' }}>
          <option value="">-</option><option value="true">Fit</option><option value="false">Unfit</option>
        </select>
      ) : (
        <input type="number" min={0} max={100} step={0.1} aria-label={`Mark for ${row.candidateName}`} value={mark} onChange={(e) => setMark(e.target.value)} style={{ ...inputStyle, width: 80 }} />
      )}
      <input ref={fileRef} type="file" accept=".pdf,.jpg,.jpeg,.png" aria-label={`Signed result sheet: ${row.candidateName}`} onChange={(e) => setFile(e.target.files?.[0] || null)} style={{ fontSize: 12, maxWidth: 190 }} />
      <Button variant="secondary" style={{ padding: '4px 10px' }} disabled={!ready || needSheet} loading={busy} onClick={() => save(false)}><Upload size={13} /> Save</Button>
      {!row.absent && <Button variant="ghost" style={{ padding: '4px 8px' }} loading={busy} onClick={() => save(true)}>Absent</Button>}
    </span>
  );
}

// A report on the stage HR attaches - the examiner's, the medical board's
// (31 Dec 2026, the director's remarks) - beside the one the system makes;
// once results are being recorded and until EXCO has decided.
function StageReportUpload({ stage, canRecord, busy, onUpload }) {
  const [file, setFile] = useState(null);
  const fileRef = useRef(null);
  useEffect(() => { setFile(null); if (fileRef.current) fileRef.current.value = ''; }, [stage.reportUrl]);
  const open = ['Recording', 'Closed'].includes(stage.status);
  if (!stage.reportUrl && !(canRecord && open)) return null;
  const send = () => { const body = new FormData(); body.append('document', file); onUpload(body); };
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
      <span style={sectionLabel}>Stage report</span>
      {stage.reportUrl
        ? <span style={{ fontSize: 13 }}><DocumentLink url={stage.reportUrl} name={stage.reportName}>{stage.reportName || 'Report'}</DocumentLink>{stage.reportUploadedAt && <span style={hintText}> · attached {showDateTime(stage.reportUploadedAt)}</span>}</span>
        : <span style={hintText}>None attached - the examiner&apos;s or board&apos;s report, if there is one.</span>}
      {canRecord && open && (
        <>
          <input ref={fileRef} type="file" accept=".pdf,.doc,.docx,.jpg,.jpeg,.png" aria-label={`${stage.name} report`}
            onChange={(e) => setFile(e.target.files?.[0] || null)} style={{ fontSize: 12, maxWidth: 220 }} />
          <Button variant="secondary" style={{ padding: '4px 10px' }} disabled={!file} loading={busy} onClick={send}>
            <Upload size={13} /> {stage.reportUrl ? 'Replace' : 'Attach'}
          </Button>
        </>
      )}
    </div>
  );
}

function StageCard({ stage, data, rank, run, base, previousOpen, staffRole, reload }) {
  const confirm = useConfirm();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const canEdit = rank >= ROLE_RANK.Senior_HR_Officer;
  const canRecord = rank >= ROLE_RANK.HR_Officer;
  const panel = stage.recordedBy === 'Panel';
  const url = `/api/selection-stages/${stage.id}`;
  const act = async (request, success) => { setBusy(true); const ok = await run(request, success); setBusy(false); return ok; };

  const remove = async () => {
    if (await confirm(`Remove the ${stage.name}?`, { title: 'Remove stage', confirmLabel: 'Remove', danger: true })) act(() => staffClient.delete(url), `${stage.name} removed.`);
  };
  const reissue = async (a) => {
    if (await confirm(`Send ${a.name} a new link? Their current link stops working.`, { title: 'New link', confirmLabel: 'Send new link' })) act(() => staffClient.post(`${url}/assessors/${a.id}/link`), `New link emailed to ${a.name}.`);
  };
  const closeStage = async () => {
    if (!(await confirm(`Close the ${stage.name}? The results can't be changed after this; the report goes to EXCO, and nobody is told anything until EXCO decides.`, { title: 'Close the stage', confirmLabel: 'Close stage' }))) return;
    act(() => staffClient.post(`${url}/close`), `${stage.name} closed - its report has gone to the assessors to sign; open it for EXCO.`);
  };
  const passed = stage.results.filter((r) => r.outcome === 'Pass').map((r) => ({ applicationId: r.applicationId, candidateName: r.candidateName }));
  const missing = stage.results.filter((r) => !r.absent && !r.done).length;

  return (
    <div style={{ borderTop: '1px solid var(--color-border)', padding: '12px 0' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <div>
          <strong>{stage.position}. {stage.name}</strong>{' '}
          <StatusBadge status={STATUS_COLORS[stage.status]} label={STATUS_LABELS[stage.status]} />
          <div style={hintText}>
            {KIND_LABELS[stage.kind]} · {RECORDER_LABELS[stage.recordedBy]} · {stage.ruleText}
            {stage.scheduledAt && <> · {showDateTime(stage.scheduledAt)}, {stage.venue}</>}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {canEdit && stage.status === 'Setup' && !editing && (
            <>
              <Button variant="ghost" style={{ padding: '4px 8px' }} onClick={() => setEditing(true)}><PenLine size={13} /> Change</Button>
              <Button variant="ghost" style={{ padding: '4px 8px' }} onClick={remove}><Trash2 size={13} /> Remove</Button>
            </>
          )}
          {['Closed', 'Decided'].includes(stage.status) && <ReportButton url={`/api/documents/stages/${stage.id}/report`} title={`${stage.name} report`}>Report for EXCO</ReportButton>}
        </div>
      </div>
      <Alert type="error" message={error} />
      <StageReportUpload stage={stage} canRecord={canRecord} busy={busy}
        onUpload={(body) => act(() => staffClient.put(`${url}/report`, body), `${stage.name} report attached.`)} />
      {stage.reopenedAt && stage.status === 'Recording' && (
        <Alert type="warning" message={`EXCO sent the results back: "${stage.reopenReason || ''}". Record them again and close the stage.`} />
      )}
      {editing && (
        <StageForm initial={stage} busy={busy} onCancel={() => setEditing(false)}
          onSave={async (body) => { if (await act(() => staffClient.patch(url, body), `${body.name} saved.`)) setEditing(false); }} />
      )}

      {panel && (
        <div style={{ marginTop: 8 }}>
          <span style={sectionLabel}>Assessors</span>
          {stage.assessors.length === 0 && <p style={hintText}>No assessors yet - add at least one before inviting the candidates.</p>}
          {stage.assessors.map((a) => (
            <div key={a.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 14, padding: '4px 0', flexWrap: 'wrap' }}>
              <span>{a.name} <span style={hintText}>{a.email}{a.tookOverFrom && ` · took over from ${a.tookOverFrom}`}{stage.status !== 'Setup' && ` · ${a.submitted} submitted`}</span></span>
              {canEdit && ['Setup', 'Recording'].includes(stage.status) && (
                <span style={{ display: 'flex', gap: 4 }}>
                  {stage.status === 'Recording' && <Button variant="ghost" style={{ padding: '2px 8px' }} onClick={() => reissue(a)}><Link2 size={13} /> New link</Button>}
                  {!a.submitted && <Button variant="ghost" style={{ padding: '2px 8px' }} aria-label={`Remove ${a.name}`}
                    onClick={() => act(() => staffClient.delete(`${url}/assessors/${a.id}`), `${a.name} removed.`)}><Trash2 size={13} /></Button>}
                </span>
              )}
            </div>
          ))}
          <SeatHandovers kind="Stage" noun="assessor" seats={stage.assessors} former={stage.formerAssessors} handovers={stage.handovers}
            staffRole={staffRole} internalDomains={data.internalDomains} open={stage.status === 'Recording'} onChanged={reload} />
          {canEdit && ['Setup', 'Recording'].includes(stage.status) && (
            <AssessorForm busy={busy} onAdd={(body) => act(() => staffClient.post(`${url}/assessors`, body), `${body.name} added.`)} />
          )}
        </div>
      )}

      {stage.status === 'Setup' && canEdit && (
        previousOpen ? <p style={{ ...hintText, marginTop: 8 }}>Candidates are invited once EXCO has decided on the stage before.</p>
          : !data.excoShortlistDecided ? <p style={{ ...hintText, marginTop: 8 }}>Candidates are invited once EXCO&apos;s decision on the interview shortlist is recorded above.</p>
            : <InviteForm stage={stage} poolCount={data.poolCount} busy={busy} onInvite={(body) => act(() => staffClient.post(`${url}/invite`, body), 'Candidates invited.')} />
      )}

      {stage.status !== 'Setup' && (
        <div style={{ marginTop: 8 }}>
          <span style={sectionLabel}>Results</span>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
            <thead>
              <tr style={{ textAlign: 'left', color: 'var(--color-text-muted)', fontSize: 12 }}>
                {stage.kind === 'Scored' && <th style={{ padding: 4 }}>Rank</th>}
                <th style={{ padding: 4 }}>Candidate</th><th style={{ padding: 4 }}>Result</th><th style={{ padding: 4 }}>Sheet</th>
                <th style={{ padding: 4 }}>{stage.status === 'Recording' ? '' : 'Outcome'}</th>
              </tr>
            </thead>
            <tbody>
              {stage.results.map((r) => (
                <tr key={r.applicationId} style={{ borderTop: '1px solid var(--color-border)' }}>
                  {stage.kind === 'Scored' && <td style={{ padding: 4 }}>{r.rank ?? ''}</td>}
                  <td style={{ padding: 4 }}>{r.candidateName}</td>
                  <td style={{ padding: 4 }}>{resultText(stage, r)}{panel && stage.status === 'Recording' && !r.done && !r.absent && r.mark != null ? ' so far' : ''}</td>
                  <td style={{ padding: 4 }}>{r.sheetUrl ? <DocumentLink url={r.sheetUrl} name={r.sheetName}>{r.sheetName || 'Sheet'}</DocumentLink> : ''}</td>
                  <td style={{ padding: 4, textAlign: 'right' }}>
                    {stage.status === 'Recording'
                      ? canRecord && <ResultEntry stage={stage} row={r} busy={busy} onSave={(row, body) => act(() => staffClient.put(`${url}/results/${row.applicationId}`, body), `${row.candidateName}'s result recorded.`)} />
                      : r.outcome && <StatusBadge status={r.outcome === 'Pass' ? 'Approved' : 'Rejected'} label={r.outcome === 'Pass' ? 'Goes on' : 'Does not go on'} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {stage.status === 'Recording' && canEdit && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10, flexWrap: 'wrap' }}>
              <Button onClick={closeStage} disabled={missing > 0} loading={busy}><Lock size={14} /> Close the stage</Button>
              {missing > 0 && <span style={hintText}>{missing} result{missing === 1 ? '' : 's'} still to come{panel ? ' from the assessors' : ''} - or mark the candidate absent.</span>}
            </div>
          )}
          {stage.status === 'Closed' && (
            <>
              <p style={{ ...hintText, marginTop: 8 }}>{stage.passed} of {stage.results.length} go on by the rule. Open the report for EXCO; record EXCO&apos;s decision with the final report and EXCO&apos;s minute.</p>
              {canRecord && (
                <ExcoDecisionForm report="Stage" reportLabel={`${stage.name} report`} candidates={passed} nextSteps={['ReopenStage', 'EndRecruitment']} busy={busy}
                  onSubmit={(body) => act(() => staffClient.post(`${url}/exco-decision`, body), 'EXCO\'s decision recorded.')} />
              )}
            </>
          )}
          <ExcoDecisionHistory decisions={stage.excoDecisions} canAttach={canRecord} onChanged={() => run(() => Promise.resolve(null))} />
        </div>
      )}
    </div>
  );
}

/** The vacancy's cut-off stages, on its Interviews tab. */
export default function SelectionStages({ vacancy, staffRole, onChanged }) {
  const reportError = useReportError();
  const rank = ROLE_RANK[staffRole] || 0;
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const base = `/api/selection-stages/vacancies/${vacancy.id}`;
  const load = useCallback(() => staffClient.get(base).then((res) => setData(res.data))
    .catch((err) => setError(err.response?.data?.error || 'Could not load the cut-off stages')), [base]);
  useEffect(() => { load(); }, [load]);
  useDashboardEvents(useCallback((event, payload) => {
    if (event === 'SelectionStagesUpdated' && payload?.vacancyId === vacancy.id) load();
  }, [load, vacancy.id]));

  const run = async (request, success) => {
    setError(''); setMessage('');
    try {
      const res = await request();
      if (res?.data?.stages) setData(res.data); else await load();
      if (success) setMessage(success);
      onChanged?.();
      return true;
    } catch (err) {
      setError(reportError(err, 'That did not work - please try again'));
      return false;
    }
  };

  if (!data) return error ? <Alert type="error" message={error} /> : null;
  const { stages } = data;
  const canEdit = rank >= ROLE_RANK.Senior_HR_Officer;
  // Nothing to show to someone who can't add stages, on a vacancy without any.
  if (!stages.length && (!canEdit || !data.canAdd)) return null;

  return (
    <Card>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 240 }}>
          <strong style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}><Filter size={16} /> Cut-off stages</strong>
          <p style={{ ...hintText, fontSize: 13, marginTop: 4 }}>
            {stages.length
              ? 'Each stage runs in turn after EXCO approves the interview shortlist: the candidates are invited, results recorded, and EXCO decides on its report. Those who don\'t go on are thanked once the job is closed. Interviews are booked when every stage is decided.'
              : 'Optional: a written test, a practical, a medical ... before the interviews, each with its own cut-off and EXCO decision. Without stages, the interviews follow EXCO\'s approval of the shortlist directly.'}
          </p>
        </div>
        {canEdit && data.canAdd && !adding && <Button variant="secondary" onClick={() => setAdding(true)}><Plus size={14} /> Add a stage</Button>}
      </div>
      <Alert type="error" message={error} />
      <Alert type="success" message={message} />
      {data.interviewsBooked && stages.length === 0 && <p style={hintText}>Interviews are already booked, so stages can&apos;t be added.</p>}
      {adding && (
        <StageForm busy={busy} onCancel={() => setAdding(false)} onSave={async (body) => {
          setBusy(true);
          const ok = await run(() => staffClient.post(base, body), `${body.name} added.`);
          setBusy(false);
          if (ok) setAdding(false);
        }} />
      )}
      {stages.map((s, i) => (
        <StageCard key={s.id} stage={s} data={data} rank={rank} run={run} base={base} staffRole={staffRole} reload={() => { load(); onChanged?.(); }}
          previousOpen={stages.slice(0, i).some((p) => p.status !== 'Decided')} />
      ))}
    </Card>
  );
}
