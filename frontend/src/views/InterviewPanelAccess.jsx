import React, { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ChevronLeft, CheckCircle2, Circle, CircleDot, FileText, LogOut, RefreshCw, Users, AlertTriangle } from 'lucide-react';
import client, { COMMITTEE_SIGN_IN_EVENT } from '../models/panelClient';
import PageHeader from '../components/PageHeader';
import Card from '../components/Card';
import Button from '../components/Button';
import Alert from '../components/Alert';
import TextArea from '../components/TextArea';
import Skeleton from '../components/Skeleton';
import { useConfirm } from '../components/ConfirmDialog';
import { Profile, AdvertPane, CodeSignIn, MicrosoftSignIn } from '../components/panel/PanelShared';
import { totalOf, complete, validMark, formatScore, groupChanges, TOTAL_MARKS } from '../utils/interviewPanel';

// Public page - an interview panelist's private link (UAT, 8 Dec 2026:
// interviews scored in the system instead of on paper). The panelist scores
// each candidate on the score sheet - marks per criterion out of 100 - at
// any time once the candidate is there; the booked time doesn't matter.
// Their marks stay private until every panelist has scored that candidate;
// then everyone's are shown. Where the totals are more than 15 apart the
// panel reviews them together: each panelist may change their own marks
// with a reason (kept) and the chair confirms the result. See backend
// interviewPanelistController.js.

const muted = { fontSize: 13, color: 'var(--color-text-muted)' };
const when = (d) => (d ? new Date(d).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'Time to be confirmed');
const STATE = {
  notStarted: { label: 'Not scored', icon: <Circle size={16} color="var(--color-border)" /> },
  draft: { label: 'Saved, not submitted', icon: <CircleDot size={16} color="var(--color-warning, #b7791f)" /> },
  submitted: { label: 'Submitted', icon: <CheckCircle2 size={16} color="var(--color-accent)" /> },
  stoodDown: { label: 'Stood down', icon: <Circle size={16} color="var(--color-text-muted)" /> }
};
const input = {
  width: 90, padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', fontFamily: 'inherit', fontSize: 15, boxSizing: 'border-box'
};

function MarksFields({ criteria, marks, comments, onMark, onComment, disabled }) {
  return criteria.map((c) => {
    const value = marks[c.id] ?? '';
    const bad = value !== '' && !validMark(c, value);
    return (
      <fieldset key={c.id} disabled={disabled} style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', padding: '10px 12px', margin: '0 0 10px' }}>
        <legend style={{ fontSize: 14, fontWeight: 600, padding: '0 4px' }}>{c.label}</legend>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <input type="number" inputMode="decimal" min={0} max={c.maxMarks} step={0.5} aria-label={`Marks for ${c.label}, out of ${c.maxMarks}`}
            value={value} onChange={(e) => onMark(c.id, e.target.value)}
            style={{ ...input, borderColor: bad ? 'var(--color-danger)' : 'var(--color-border)' }} />
          <span style={muted}>out of {c.maxMarks}</span>
          {bad && <span style={{ fontSize: 13, color: 'var(--color-danger)' }}>0 to {c.maxMarks}, in half marks</span>}
        </div>
        {onComment && (
          <input aria-label={`Comment on ${c.label}`} placeholder="Comment (optional)" value={comments?.[c.id] || ''} onChange={(e) => onComment(c.id, e.target.value)}
            style={{ marginTop: 8, width: '100%', padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', fontFamily: 'inherit', fontSize: 13, boxSizing: 'border-box' }} />
        )}
      </fieldset>
    );
  });
}

function ScoreSheet({ apiBase, data, onChanged }) {
  const confirm = useConfirm();
  const [marks, setMarks] = useState(data.mine?.marks || {});
  const [comments, setComments] = useState(data.mine?.comments || {});
  const [comment, setComment] = useState(data.mine?.comment || '');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [standingDown, setStandingDown] = useState(false);
  const [reason, setReason] = useState('');
  useEffect(() => {
    setMarks(data.mine?.marks || {}); setComments(data.mine?.comments || {}); setComment(data.mine?.comment || '');
    setError(''); setMessage(''); setStandingDown(false);
  }, [data]);

  if (data.mine?.conflict) return <Card><Alert type="info" message={`You stood down for this candidate: ${data.mine.conflict.reason}`} /></Card>;

  const total = totalOf(data.criteria, marks);
  const body = () => ({
    marks: Object.fromEntries(Object.entries(marks).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, Number(v)])),
    comments, comment
  });
  const run = async (work, done) => {
    setError(''); setMessage(''); setBusy(true);
    try {
      await work();
      if (done) setMessage(done);
      await onChanged();
    } catch (err) {
      setError(err.response?.data?.error || 'That did not work');
    } finally {
      setBusy(false);
    }
  };
  const save = () => run(() => client.put(`${apiBase}/candidates/${data.roundId}/marks`, body()), 'Saved. Submit when you have finished.');
  const submit = async () => {
    if (!(await confirm(`Submit your marks for ${data.candidate.fullName} (${formatScore(total)} out of ${TOTAL_MARKS})? You can't change them afterwards, unless the panel reviews this result.`,
      { title: 'Submit marks', confirmLabel: 'Submit' }))) return;
    await run(() => client.post(`${apiBase}/candidates/${data.roundId}/submit`, body()));
  };
  const standDown = async () => {
    if (!(await confirm('Stand down for this candidate? Any marks you saved are cleared.', { title: 'Conflict of interest', confirmLabel: 'Stand down', danger: true }))) return;
    await run(() => client.post(`${apiBase}/candidates/${data.roundId}/conflict`, { reason }));
  };

  return (
    <Card>
      <h3 style={{ marginTop: 0 }}>Your marks</h3>
      <Alert type="error" message={error} />
      <Alert type="success" message={message} />
      {data.mine?.submitted && <Alert type="success" message={`You submitted ${formatScore(data.mine.total)} out of ${TOTAL_MARKS}.`} />}
      <MarksFields criteria={data.criteria} marks={marks} comments={comments} disabled={!data.editable}
        onMark={(id, v) => setMarks({ ...marks, [id]: v })} onComment={(id, v) => setComments({ ...comments, [id]: v })} />
      <p style={{ fontSize: 16, fontWeight: 600, margin: '4px 0 12px' }}>Total: {formatScore(total)} / {TOTAL_MARKS}</p>
      {(data.editable || comment) && (
        <TextArea label="Overall comment (optional)" value={comment} onChange={(e) => setComment(e.target.value)} disabled={!data.editable} />
      )}
      {data.editable && (
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button variant="secondary" onClick={save} loading={busy}>Save</Button>
            <Button onClick={submit} disabled={!complete(data.criteria, marks)} loading={busy}>Submit marks</Button>
            <Button variant="ghost" onClick={() => setStandingDown(!standingDown)}>I have a conflict of interest</Button>
          </div>
          {!complete(data.criteria, marks) && <p style={{ ...muted, marginTop: 8 }}>Give a mark for every criterion to submit.</p>}
          {standingDown && (
            <div style={{ marginTop: 12 }}>
              <TextArea label="Why you should not score this candidate" required value={reason} onChange={(e) => setReason(e.target.value)} />
              <Button variant="danger" onClick={standDown} disabled={reason.trim().length < 3} loading={busy}>Stand down</Button>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

// Everyone's marks, once every panelist has scored the candidate - and the
// review when their totals are far apart.
function PanelScores({ apiBase, data, onChanged }) {
  const p = data.panel;
  const [revising, setRevising] = useState(false);
  const [marks, setMarks] = useState({});
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const act = async (work) => {
    setError(''); setBusy(true);
    try {
      await work();
      setRevising(false); setReason(''); setNote('');
      await onChanged();
    } catch (err) {
      setError(err.response?.data?.error || 'That did not work');
    } finally {
      setBusy(false);
    }
  };
  const history = p.scores.flatMap((s) => s.changes || []);
  const cell = { padding: '6px 8px', borderBottom: '1px solid var(--color-border)', textAlign: 'right' };
  return (
    <Card>
      <h3 style={{ marginTop: 0, display: 'flex', gap: 8, alignItems: 'center' }}><Users size={18} /> The panel&apos;s marks</h3>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 13 }}>
          <thead>
            <tr>
              <th style={{ ...cell, textAlign: 'left' }}>Criterion</th>
              {p.scores.map((s) => <th key={s.name} style={cell}>{s.name}</th>)}
            </tr>
          </thead>
          <tbody>
            {data.criteria.map((c) => (
              <tr key={c.id}>
                <td style={{ ...cell, textAlign: 'left' }}>{c.label} <span style={muted}>/ {c.maxMarks}</span></td>
                {p.scores.map((s) => <td key={s.name} style={cell}>{formatScore(s.marks?.[c.id])}</td>)}
              </tr>
            ))}
            <tr>
              <td style={{ ...cell, textAlign: 'left', fontWeight: 600 }}>Total</td>
              {p.scores.map((s) => <td key={s.name} style={{ ...cell, fontWeight: 600 }}>{formatScore(s.total)}</td>)}
            </tr>
          </tbody>
        </table>
      </div>
      <p style={{ fontSize: 14, margin: '10px 0' }}>
        Oral interview score (the average): <strong>{formatScore(p.oral)}</strong> · totals {formatScore(p.spread)} marks apart
      </p>
      <Alert type="error" message={error} />
      {p.needsReview && (
        <Alert type="warning" message={`${p.spread > 15 ? 'The panelists\' totals are more than 15 marks apart.' : 'The panelists\' totals were more than 15 marks apart, so the panel is reviewing this result.'} Discuss this candidate together: any panelist may change their own marks, giving the reason, and ${p.confirmer || 'the chair'} then confirms the result - also once the totals are closer.`} />
      )}
      {p.review && <Alert type="success" message={`Result confirmed by ${p.review.by}: ${p.review.note}`} />}
      {p.canRevise && !revising && (
        <Button variant="secondary" onClick={() => { setRevising(true); setMarks(data.mine?.marks || {}); }}>Change my marks</Button>
      )}
      {revising && (
        <div style={{ marginTop: 12 }}>
          <MarksFields criteria={data.criteria} marks={marks} onMark={(id, v) => setMarks({ ...marks, [id]: v })} />
          <p style={{ fontWeight: 600 }}>New total: {formatScore(totalOf(data.criteria, marks))} / {TOTAL_MARKS}</p>
          <TextArea label="Why you are changing your marks (kept with the change)" required value={reason} onChange={(e) => setReason(e.target.value)} />
          <div style={{ display: 'flex', gap: 8 }}>
            <Button onClick={() => act(() => client.put(`${apiBase}/candidates/${data.roundId}/revise`, { marks, reason }))}
              disabled={!complete(data.criteria, marks) || reason.trim().length < 10} loading={busy}>Change my marks</Button>
            <Button variant="ghost" onClick={() => setRevising(false)} disabled={busy}>Cancel</Button>
          </div>
        </div>
      )}
      {p.canConfirm && !revising && (
        <div style={{ marginTop: 12 }}>
          <TextArea label="What the panel agreed (recorded in the interview report)" required value={note} onChange={(e) => setNote(e.target.value)} />
          <Button onClick={() => act(() => client.post(`${apiBase}/candidates/${data.roundId}/confirm`, { note }))} disabled={note.trim().length < 10} loading={busy}>
            Confirm the result
          </Button>
        </div>
      )}
      {history.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <strong style={{ fontSize: 14 }}>Changes at the review</strong>
          <ul style={{ margin: '4px 0 0', paddingLeft: 18, fontSize: 13 }}>
            {groupChanges(history).map((g, i) => (
              <li key={i}>
                {g.name}: {g.marks.map((h) => `${data.criteria.find((c) => c.id === h.criterionId)?.label || h.criterionId} ${formatScore(h.from)} → ${formatScore(h.to)}`).join('; ')}
                <span style={{ display: 'block', color: 'var(--color-text-muted)' }}>Reason: {g.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

export default function InterviewPanelAccess() {
  const { token } = useParams();
  const apiBase = `/api/interview-panel/${token}`;
  const [ctx, setCtx] = useState(null);
  const [signIn, setSignIn] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('candidates');
  const [openId, setOpenId] = useState(null);
  const [candidate, setCandidate] = useState(null);
  const [advert, setAdvert] = useState(null);
  const [advertError, setAdvertError] = useState('');

  const load = useCallback(() => client.get(apiBase)
    .then((res) => { setCtx(res.data); setSignIn(null); setError(''); })
    .catch((err) => {
      setCtx(null);
      if (err.response?.data?.code === 'VERIFICATION_REQUIRED') { setSignIn(err.response.data); setError(''); return; }
      setError(err.response?.data?.error || 'This link is not valid.');
    }), [apiBase]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const back = (e) => { setCtx(null); setOpenId(null); setSignIn(e.detail); };
    window.addEventListener(COMMITTEE_SIGN_IN_EVENT, back);
    return () => window.removeEventListener(COMMITTEE_SIGN_IN_EVENT, back);
  }, []);
  useEffect(() => {
    if (tab !== 'advert' || advert || advertError || !ctx) return;
    client.get(`${apiBase}/advert`).then((res) => setAdvert(res.data)).catch((err) => setAdvertError(err.response?.data?.error || 'Could not load the advert'));
  }, [tab, advert, advertError, ctx, apiBase]);

  const openCandidate = useCallback((roundId) => {
    setOpenId(roundId);
    if (!roundId) { setCandidate(null); return Promise.resolve(); }
    return client.get(`${apiBase}/candidates/${roundId}`)
      .then((res) => setCandidate(res.data))
      .catch((err) => setError(err.response?.data?.error || 'Could not load this candidate'));
  }, [apiBase]);
  const refresh = async () => {
    await load();
    if (openId) await openCandidate(openId);
  };
  const signOut = async () => {
    try { await client.delete(`${apiBase}/session`); } catch { /* signed out below either way */ }
    setCtx(null); setOpenId(null); setSignIn(null);
    await load();
  };

  const wrap = (children) => <div style={{ maxWidth: 1200, margin: '0 auto' }}>{children}</div>;
  if (signIn?.method === 'microsoft') return <MicrosoftSignIn apiBase={apiBase} title="Interview panel" info={signIn} onSignedIn={load} />;
  if (signIn) return <CodeSignIn apiBase={apiBase} title="Interview panel" info={signIn} onSignedIn={load} />;
  if (error && !ctx) return wrap(<><PageHeader title="Interview panel" /><Alert type="error" message={error} /></>);
  if (!ctx) return wrap(<><Skeleton width={260} height={22} style={{ marginBottom: 12 }} /><Skeleton width="100%" height={200} radius={6} /></>);

  const role = ctx.isChair ? ', you chair this panel' : ctx.isSecretary ? ', you are the panel secretary' : '';
  const done = ctx.candidates.filter((c) => c.state === 'submitted' || c.state === 'stoodDown').length;

  return wrap(
    <>
      <PageHeader
        title={`Interview panel - ${ctx.vacancy.jobRef} ${ctx.vacancy.title}`}
        subtitle={`Hi ${ctx.name}${role}. Score each candidate during or straight after their interview - your marks stay private until every panelist has scored them.`}
        actions={<div style={{ display: 'flex', gap: 6 }}>
          <Button variant="ghost" onClick={refresh}><RefreshCw size={14} /> Refresh</Button>
          <Button variant="ghost" onClick={signOut}><LogOut size={14} /> Sign out</Button>
        </div>}
      />
      <Alert type="error" message={error} />
      {/* EXCO sent the report back: any submitted marks may be changed, with a reason. */}
      {ctx.reopened && (
        <Alert type="warning" message={`EXCO has asked the panel to review its scores: "${ctx.reopened.reason || ''}". You can change any marks you submitted - open a candidate and choose "Change my marks", giving your reason. Every change is kept.`} />
      )}
      <div role="tablist" style={{ display: 'flex', gap: 4, borderBottom: '1px solid var(--color-border)', marginBottom: 12 }}>
        {[['candidates', 'Candidates'], ['advert', 'The advert']].map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} type="button" onClick={() => setTab(k)} style={{
            background: 'none', border: 'none', padding: '8px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 14, fontWeight: 600,
            borderBottom: `2px solid ${tab === k ? 'var(--color-primary)' : 'transparent'}`, color: tab === k ? 'var(--color-primary-dark)' : 'var(--color-text-muted)'
          }}>{k === 'advert' && <FileText size={13} />} {label}</button>
        ))}
      </div>

      {tab === 'advert' ? (
        <AdvertPane advert={advert} error={advertError} />
      ) : openId ? (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, gap: 8, flexWrap: 'wrap' }}>
            <Button variant="ghost" onClick={() => openCandidate(null)}><ChevronLeft size={14} /> All candidates</Button>
            {candidate && <span style={muted}>Interview {candidate.roundNumber > 1 ? `round ${candidate.roundNumber}, ` : ''}booked for {when(candidate.scheduledDate)}</span>}
          </div>
          {!candidate ? <Skeleton width="100%" height={240} radius={6} /> : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4" style={{ alignItems: 'start' }}>
              <Profile applicant={candidate} />
              <div style={{ display: 'grid', gap: 16 }}>
                <ScoreSheet apiBase={apiBase} data={candidate} onChanged={refresh} />
                {candidate.panel
                  ? <PanelScores apiBase={apiBase} data={candidate} onChanged={refresh} />
                  : candidate.mine?.submitted && candidate.waitingFor.length > 0 && (
                    <Alert type="info" message={`The panel's marks show here once everyone has scored. Still to score: ${candidate.waitingFor.join(', ')}.`} />
                  )}
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          <p style={muted}>
            {done} of {ctx.candidates.length} done. The score sheet is out of {TOTAL_MARKS}
            {ctx.competencyWeight ? `; HR adds the competency assessment (${ctx.competencyWeight}%) for the final score` : ''}, and {ctx.passMark} passes.
          </p>
          <Card style={{ padding: 0, overflow: 'hidden' }}>
            {ctx.candidates.length === 0 && <p style={{ ...muted, margin: 0, padding: 12 }}>No interviews booked yet.</p>}
            {ctx.candidates.map((c, i) => (
              <button key={c.roundId} type="button" onClick={() => openCandidate(c.roundId)} className="list-row" style={{
                display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', textAlign: 'left', gap: 8, flexWrap: 'wrap',
                background: 'var(--color-bg)', border: 'none', borderTop: i ? '1px solid var(--color-border)' : 'none',
                padding: '10px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 14, color: 'var(--color-text)'
              }}>
                <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  {STATE[c.state].icon}
                  <span>
                    <strong>{c.candidateName}</strong>
                    <span style={{ ...muted, display: 'block' }}>{when(c.scheduledDate)}</span>
                  </span>
                </span>
                <span style={{ ...muted, display: 'flex', gap: 10, alignItems: 'center' }}>
                  {c.needsReview && <span style={{ color: 'var(--color-danger)', display: 'flex', gap: 4, alignItems: 'center' }}><AlertTriangle size={14} /> Panel review</span>}
                  <span>{STATE[c.state].label}{c.myTotal != null && c.state !== 'notStarted' ? ` · ${formatScore(c.myTotal)}` : ''}</span>
                  <span>{c.panelDone ? `Panel average ${formatScore(c.oral)}` : `${c.scored} of ${ctx.panelists.length} scored`}</span>
                </span>
              </button>
            ))}
          </Card>
        </>
      )}
    </>
  );
}
