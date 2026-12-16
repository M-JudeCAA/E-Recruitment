import React, { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ChevronLeft, CheckCircle2, Circle, CircleDot, FileText, LogOut, RefreshCw, Users, Lock } from 'lucide-react';
import client, { COMMITTEE_SIGN_IN_EVENT } from '../models/panelClient';
import PageHeader from '../components/PageHeader';
import Card from '../components/Card';
import Button from '../components/Button';
import Alert from '../components/Alert';
import TextArea from '../components/TextArea';
import Skeleton from '../components/Skeleton';
import { useConfirm } from '../components/ConfirmDialog';
import { Profile, AdvertPane, CodeSignIn, MicrosoftSignIn, ReportSigning } from '../components/panel/PanelShared';
import OwnHandover from '../components/panel/OwnHandover';
import { SheetEditor, AssessmentEntry } from '../components/InterviewPanel';
import SheetLock from '../components/SheetLock';
import { totalOf, complete, validMark, formatScore, groupChanges, finalScoreLine, TOTAL_MARKS } from '../utils/interviewPanel';

// Public page - an interview panelist's private link (UAT, 8 Dec 2026:
// interviews scored in the system instead of on paper). The panelist scores
// each candidate on the score sheet - marks per criterion out of 100 - at
// any time once the candidate is there; the booked time doesn't matter.
// Their marks stay private until every panelist has scored that candidate;
// then everyone's are shown. Since 14 Dec 2026 a panelist may change their
// own submitted marks at any time until the panel closes, giving a reason
// (kept, and printed in the interview report); there is no review of far
// apart totals any more. The secretary doesn't score: they follow the
// results and, with the chair, close the panel from here. See backend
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

// What the panelist before them in this place did for the candidate. Their
// marks stay private until the whole panel has scored (mine.hidden).
function inheritedText(data) {
  const who = `${data.inheritedFrom}, whose place you took,`;
  if (data.mine?.conflict) return `${who} stood down for this candidate. That stands.`;
  if (data.mine?.hidden) return `${who} has already scored this candidate. Their marks stand, and you will see them with everyone's once the whole panel has scored.`;
  return `${who} submitted ${formatScore(data.mine?.total)} out of ${TOTAL_MARKS}. That stands.`;
}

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
  // The secretary doesn't score (14 Dec 2026).
  if (!data.scores) return null;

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
    if (!(await confirm(`Submit your marks for ${data.candidate.fullName} (${formatScore(total)} out of ${TOTAL_MARKS})? You can still change them until the panel closes, giving your reason.`,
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
      {data.inheritedFrom
        ? <Alert type="info" message={inheritedText(data)} />
        : data.mine?.submitted && <Alert type="success" message={`You submitted ${formatScore(data.mine.total)} out of ${TOTAL_MARKS}.`} />}
      {data.canRevise && !data.panel && <ReviseMarks apiBase={apiBase} data={data} onChanged={onChanged} />}
      {!data.mine?.hidden && (
        <>
          <MarksFields criteria={data.criteria} marks={marks} comments={comments} disabled={!data.editable}
            onMark={(id, v) => setMarks({ ...marks, [id]: v })} onComment={(id, v) => setComments({ ...comments, [id]: v })} />
          <p style={{ fontSize: 16, fontWeight: 600, margin: '4px 0 12px' }}>Total: {formatScore(total)} / {TOTAL_MARKS}</p>
        </>
      )}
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

// Everyone's marks, once every panelist has scored the candidate.
// A panelist changes their own submitted marks, with the reason (kept) - at
// any time until the panel closes.
function ReviseMarks({ apiBase, data, onChanged }) {
  const [revising, setRevising] = useState(false);
  const [marks, setMarks] = useState({});
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setError(''); setBusy(true);
    try {
      await client.put(`${apiBase}/candidates/${data.roundId}/revise`, { marks, reason });
      setRevising(false); setReason('');
      await onChanged();
    } catch (err) {
      setError(err.response?.data?.error || 'That did not work');
    } finally {
      setBusy(false);
    }
  };
  if (!revising) {
    return <Button variant="secondary" onClick={() => { setRevising(true); setMarks(data.mine?.marks || {}); }}>Change my marks</Button>;
  }
  return (
    <div style={{ marginTop: 12 }}>
      <Alert type="error" message={error} />
      <MarksFields criteria={data.criteria} marks={marks} onMark={(id, v) => setMarks({ ...marks, [id]: v })} />
      <p style={{ fontWeight: 600 }}>New total: {formatScore(totalOf(data.criteria, marks))} / {TOTAL_MARKS}</p>
      <TextArea label="Why you are changing your marks (kept with the change, and printed in the interview report)" required value={reason} onChange={(e) => setReason(e.target.value)} />
      <div style={{ display: 'flex', gap: 8 }}>
        <Button onClick={save} disabled={!complete(data.criteria, marks) || reason.trim().length < 10} loading={busy}>Change my marks</Button>
        <Button variant="ghost" onClick={() => setRevising(false)} disabled={busy}>Cancel</Button>
      </div>
      {reason.trim().length > 0 && reason.trim().length < 10 && <p style={{ ...muted, marginTop: 6 }}>Give a reason of at least 10 characters.</p>}
    </div>
  );
}

function PanelScores({ apiBase, data, onChanged }) {
  const p = data.panel;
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
        Oral interview score (the average): <strong>{formatScore(p.oral)}</strong>
        {p.final != null && p.final !== p.oral && <> · final score <strong>{formatScore(p.final)}</strong></>}
      </p>
      {/* A review the chair confirmed before 14 Dec 2026, kept for the record. */}
      {p.review && <Alert type="success" message={`Result confirmed by ${p.review.by}: ${p.review.note}`} />}
      {p.canRevise && <ReviseMarks apiBase={apiBase} data={data} onChanged={onChanged} />}
      {history.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <strong style={{ fontSize: 14 }}>Changes panelists made to their marks</strong>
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

// Before scoring (UAT, 14 Dec 2026): the secretary - the chair when there is
// none - prepares the score sheet and locks it; the chair then opens scoring.
function SetupView({ apiBase, ctx, onUpdated }) {
  const confirm = useConfirm();
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const s = ctx.setup;
  const act = async (work, done) => {
    setError(''); setMessage(''); setBusy(true);
    try {
      const res = await work();
      onUpdated(res.data);
      if (done) setMessage(done);
    } catch (err) {
      setError(err.response?.data?.error || 'That did not work');
    } finally {
      setBusy(false);
    }
  };
  const open = async () => {
    if (!(await confirm('Open scoring? The booked interviews are given to the panel, and every panelist is emailed their private link.', { title: 'Open scoring', confirmLabel: 'Open scoring' }))) return;
    act(() => client.post(`${apiBase}/open`), 'Scoring is open - every panelist has been emailed their link.');
  };
  return (
    <Card>
      <Alert type="error" message={error} />
      <Alert type="success" message={message} />
      <p style={{ ...muted, marginTop: 0 }}>
        {s.canEditSheet
          ? 'Check the score sheet - the criteria, their marks and the other assessments with their shares of the final mark - make any changes, and lock it.'
          : 'The secretary prepares the score sheet and locks it.'}
        {ctx.isChair ? ' Once it is locked you open scoring here.' : ' The chair then opens scoring.'}
      </p>
      <SheetEditor criteria={ctx.criteria} assessments={ctx.assessments} editable={s.canEditSheet && !s.sheetLockedAt} busy={busy}
        onSave={(criteria, assessments) => act(() => client.patch(`${apiBase}/sheet`, { criteria, assessments }), 'Score sheet saved.')} />
      <SheetLock lockedAt={s.sheetLockedAt} lockedBy={s.sheetLockedBy} noun="score sheet" busy={busy}
        onLock={s.canEditSheet ? () => act(() => client.post(`${apiBase}/sheet/lock`), 'Score sheet locked.') : null}
        onUnlock={s.canEditSheet ? () => act(() => client.delete(`${apiBase}/sheet/lock`), 'Score sheet unlocked.') : null} />
      {s.canOpen && (
        <div>
          <Button onClick={open} loading={busy} disabled={s.openProblems.length > 0}>Open scoring</Button>
          {s.openProblems.map((p) => <span key={p} style={{ ...muted, marginLeft: 8 }}>{p}</span>)}
        </div>
      )}
    </Card>
  );
}

// The secretary (the chair when there is none) enters each candidate's mark
// for each of the other assessments, with the signed result sheet (15 Dec 2026).
function AssessmentMarks({ apiBase, ctx, onSaved }) {
  const reportError = (err, fallback) => err.response?.data?.error || fallback;
  const cellStyle = { padding: '8px 10px', borderTop: '1px solid var(--color-border)', textAlign: 'left', verticalAlign: 'top', fontSize: 13 };
  return (
    <Card style={{ marginTop: 16 }}>
      <strong>Assessment marks</strong>
      <p style={{ ...muted, marginTop: 4 }}>
        Enter each candidate&apos;s mark out of 100 for each assessment, and attach the signed result sheet the first time. {finalScoreLine(ctx.assessments)}
      </p>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ borderCollapse: 'collapse', width: '100%' }}>
          <thead>
            <tr>{['Candidate', ...ctx.assessments.map((a) => `${a.label} (${a.weight}%)`)].map((h) => <th key={h} style={{ ...cellStyle, borderTop: 'none', fontWeight: 600 }}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {ctx.candidates.map((c) => (
              <tr key={c.roundId}>
                <td style={cellStyle}><strong>{c.candidateName}</strong></td>
                {ctx.assessments.map((a) => (
                  <td key={a.id} style={cellStyle}>
                    <AssessmentEntry candidateName={c.candidateName} assessment={a} mark={c.assessmentMarks?.[a.id]?.mark}
                      sheet={c.assessmentMarks?.[a.id]} url={`${apiBase}/candidates/${c.roundId}/assessments/${a.id}`}
                      client={client} onSaved={onSaved} reportError={reportError} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

// The chair and the secretary close the panel from their link once every
// candidate on the list is scored - what still stops it is listed. HR can
// also close it (and only HR can close it with marks left unsubmitted).
function ClosePanel({ apiBase, ctx, onClosed }) {
  const confirm = useConfirm();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const p = ctx.closeProblems || {};
  const lines = [
    p.notScored?.length && `Not scored yet: ${p.notScored.join(', ')}.`,
    p.tooFew?.length && `Fewer than two panelists have scored: ${p.tooFew.join(', ')}.`,
    p.assessments?.length && `Assessment marks still to enter: ${p.assessments.join('; ')}.`,
    p.drafts?.length && `Marks saved but not submitted: ${p.drafts.join(', ')}.`
  ].filter(Boolean);
  const close = async () => {
    if (!(await confirm('Close the interview panel? Nobody can change their marks after this, and HR prints the interview report for signature.', { title: 'Close the panel', confirmLabel: 'Close the panel' }))) return;
    setError(''); setBusy(true);
    try {
      const res = await client.post(`${apiBase}/close`);
      onClosed(res.data?.message || 'The interview panel is closed.');
    } catch (err) {
      setError(err.response?.data?.error || 'The panel could not be closed');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card style={{ marginTop: 16 }}>
      <h3 style={{ marginTop: 0, display: 'flex', gap: 8, alignItems: 'center' }}><Lock size={18} /> Close the panel</h3>
      <p style={{ ...muted, marginTop: 0 }}>
        As {ctx.isChair ? 'the chair' : 'the secretary'}, you close the panel once every candidate has been scored. Panelists can change their marks until then.
      </p>
      <Alert type="error" message={error} />
      {lines.length > 0 && (
        <ul style={{ margin: '0 0 12px', paddingLeft: 18, fontSize: 14 }}>{lines.map((l) => <li key={l}>{l}</li>)}</ul>
      )}
      <Button onClick={close} disabled={lines.length > 0 || ctx.candidates.length === 0} loading={busy}>Close the panel</Button>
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
  const [closed, setClosed] = useState('');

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
  if (closed && !ctx?.signingOnly) return wrap(<><PageHeader title="Interview panel" /><Alert type="success" message={closed} /></>);
  if (signIn?.method === 'microsoft') return <MicrosoftSignIn apiBase={apiBase} title="Interview panel" info={signIn} onSignedIn={load} />;
  if (signIn) return <CodeSignIn apiBase={apiBase} title="Interview panel" info={signIn} onSignedIn={load} />;
  if (error && !ctx) return wrap(<><PageHeader title="Interview panel" /><Alert type="error" message={error} /></>);
  if (!ctx) return wrap(<><Skeleton width={260} height={22} style={{ marginBottom: 12 }} /><Skeleton width="100%" height={200} radius={6} /></>);
  if (ctx.signingOnly) return wrap(<>{closed && <Alert type="success" message={closed} />}<ReportSigning apiBase={apiBase} title="Interview panel" ctx={ctx} onSigned={setCtx} onSignOut={signOut} /></>);

  const role = ctx.isChair ? ', you chair this panel' : ctx.isSecretary ? ', you are the panel secretary' : '';
  if (ctx.stage === 'Setup') {
    return wrap(
      <>
        <PageHeader title={`Interview panel - ${ctx.vacancy.jobRef} ${ctx.vacancy.title}`} subtitle={`Hi ${ctx.name}${role}. Scoring hasn't opened yet.`}
          actions={<Button variant="ghost" onClick={signOut}><LogOut size={14} /> Sign out</Button>} />
        <SetupView apiBase={apiBase} ctx={ctx} onUpdated={setCtx} />
        <OwnHandover apiBase={apiBase} what="interview panel" withTitle />
      </>
    );
  }
  const done = ctx.scores
    ? ctx.candidates.filter((c) => c.state === 'submitted' || c.state === 'stoodDown').length
    : ctx.candidates.filter((c) => c.panelDone).length;

  return wrap(
    <>
      <PageHeader
        title={`Interview panel - ${ctx.vacancy.jobRef} ${ctx.vacancy.title}`}
        subtitle={ctx.scores
          ? `Hi ${ctx.name}${role}. Score each candidate during or straight after their interview - your marks stay private until every panelist has scored them.`
          : `Hi ${ctx.name}${role}. The secretary doesn't score: you see each candidate's results once the panel has scored them, and close the panel with the chair.`}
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
                  : (candidate.mine?.submitted || !candidate.scores) && candidate.waitingFor.length > 0 && (
                    <Alert type="info" message={`The panel's marks show here once everyone has scored. Still to score: ${candidate.waitingFor.join(', ')}.`} />
                  )}
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          <p style={muted}>
            {done} of {ctx.candidates.length} {ctx.scores ? 'done' : 'scored by the panel'}. The score sheet is out of {TOTAL_MARKS}
            {ctx.assessments?.length
              ? `. ${finalScoreLine(ctx.assessments)} A final score of ${ctx.passMark} or more passes.`
              : `, and ${ctx.passMark} passes.`}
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
                  {ctx.scores && <span>{STATE[c.state].label}{c.myTotal != null && c.state !== 'notStarted' ? ` · ${formatScore(c.myTotal)}` : ''}</span>}
                  <span>{c.panelDone && c.oral != null ? `Panel average ${formatScore(c.oral)}` : `${c.scored} of ${c.scorers ?? ctx.panelists.length} scored`}</span>
                </span>
              </button>
            ))}
          </Card>
          {ctx.entersMarks && ctx.assessments?.length > 0 && <AssessmentMarks apiBase={apiBase} ctx={ctx} onSaved={refresh} />}
          {ctx.canClose && <ClosePanel apiBase={apiBase} ctx={ctx} onClosed={(text) => { setClosed(text); load(); }} />}
          <OwnHandover apiBase={apiBase} what="interview panel" withTitle />
        </>
      )}
    </>
  );
}
