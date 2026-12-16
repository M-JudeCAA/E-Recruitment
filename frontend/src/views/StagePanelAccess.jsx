import React, { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { CheckCircle2, Circle, CircleDot, LogOut, RefreshCw } from 'lucide-react';
import client, { COMMITTEE_SIGN_IN_EVENT } from '../models/panelClient';
import PageHeader from '../components/PageHeader';
import Card from '../components/Card';
import Button from '../components/Button';
import Alert from '../components/Alert';
import Skeleton from '../components/Skeleton';
import { useConfirm } from '../components/ConfirmDialog';
import { CodeSignIn, MicrosoftSignIn, ReportSigning } from '../components/panel/PanelShared';
import { readMark } from '../utils/selectionStages';
import OwnHandover from '../components/panel/OwnHandover';
import { showDateTime } from '../utils/dates';

// Public page - an assessor's private link for a cut-off stage (15 Dec 2026;
// backend stagePanelController.js): a written test, a practical, a medical.
// The assessor signs in as committee members do (Microsoft for UCAA
// addresses, else an emailed code), then records each candidate's mark out
// of 100 - or fit / unfit - and submits it. They see only their own marks; a
// submitted mark can be changed until HR closes the stage. The stage's
// result is the average of the assessors' marks (fit only when every
// assessor says fit).

const muted = { fontSize: 13, color: 'var(--color-text-muted)' };
const field = { padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', fontFamily: 'inherit', fontSize: 15, boxSizing: 'border-box' };

function CandidateRow({ apiBase, stage, c, onSaved }) {
  const confirm = useConfirm();
  const [mark, setMark] = useState(c.mark ?? '');
  const [fit, setFit] = useState(c.fit);
  const [comment, setComment] = useState(c.comment || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => { setMark(c.mark ?? ''); setFit(c.fit); setComment(c.comment || ''); }, [c.mark, c.fit, c.comment, c.submitted]);
  const fitStage = stage.kind === 'FitUnfit';
  const ready = fitStage ? fit != null : readMark(mark) != null;
  const badMark = !fitStage && String(mark) !== '' && readMark(mark) == null;

  const save = async (submit) => {
    if (submit && !(await confirm(`Submit ${fitStage ? (fit ? 'fit' : 'unfit') : `${readMark(mark)} out of 100`} for ${c.candidateName}? You can still change it until HR closes the stage.`,
      { title: 'Submit', confirmLabel: 'Submit' }))) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const res = await client.put(`${apiBase}/candidates/${c.applicationId}`, { ...(fitStage ? { fit } : { mark }), comment, submit });
      setMessage(submit ? 'Submitted.' : 'Saved - submit when you are sure.');
      onSaved(res.data);
    } catch (err) {
      setError(err.response?.data?.error || 'That did not work - please try again');
    } finally {
      setBusy(false);
    }
  };

  const icon = c.absent ? <Circle size={16} color="var(--color-text-muted)" />
    : c.submitted ? <CheckCircle2 size={16} color="var(--color-accent)" />
      : (c.mark != null || c.fit != null) ? <CircleDot size={16} color="var(--color-warning, #b7791f)" /> : <Circle size={16} color="var(--color-border)" />;
  return (
    <div style={{ borderTop: '1px solid var(--color-border)', padding: '12px' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
        {icon} <strong>{c.candidateName}</strong>
        <span style={muted}>{c.absent ? 'Absent (marked by HR)' : c.submitted ? 'Submitted' : (c.mark != null || c.fit != null) ? 'Saved, not submitted' : 'To record'}</span>
      </div>
      {!c.absent && c.inheritedFrom && (
        <p style={{ ...muted, margin: 0 }}>
          Recorded by {c.inheritedFrom}, whose place you took. Their result stands.
        </p>
      )}
      {!c.absent && !c.inheritedFrom && (
        <>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            {fitStage ? (
              <span role="radiogroup" aria-label={`Fit or unfit: ${c.candidateName}`} style={{ display: 'flex', gap: 12 }}>
                <label><input type="radio" name={`fit-${c.applicationId}`} checked={fit === true} onChange={() => setFit(true)} /> Fit</label>
                <label><input type="radio" name={`fit-${c.applicationId}`} checked={fit === false} onChange={() => setFit(false)} /> Unfit</label>
              </span>
            ) : (
              <>
                <input type="number" inputMode="decimal" min={0} max={100} step={0.1} aria-label={`Mark for ${c.candidateName}, out of 100`}
                  value={mark} onChange={(e) => setMark(e.target.value)} style={{ ...field, width: 100, borderColor: badMark ? 'var(--color-danger)' : 'var(--color-border)' }} />
                <span style={muted}>out of 100</span>
              </>
            )}
            <input aria-label={`Comment on ${c.candidateName}`} placeholder="Comment (optional)" value={comment} onChange={(e) => setComment(e.target.value)}
              style={{ ...field, flex: 1, minWidth: 180, fontSize: 13 }} />
            <Button variant="secondary" onClick={() => save(false)} loading={busy} disabled={badMark}>Save</Button>
            <Button onClick={() => save(true)} loading={busy} disabled={!ready}>{c.submitted ? 'Submit change' : 'Submit'}</Button>
          </div>
          {badMark && <p style={{ fontSize: 13, color: 'var(--color-danger)', margin: '4px 0 0' }}>A mark from 0 to 100.</p>}
          <Alert type="error" message={error} />
          {message && <p style={{ ...muted, margin: '4px 0 0' }}>{message}</p>}
        </>
      )}
    </div>
  );
}

export default function StagePanelAccess() {
  const { token } = useParams();
  const apiBase = `/api/stage-panel/${token}`;
  const [ctx, setCtx] = useState(null);
  const [signIn, setSignIn] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(() => client.get(apiBase)
    .then((res) => { setCtx(res.data); setSignIn(null); setError(''); })
    .catch((err) => {
      setCtx(null);
      if (err.response?.data?.code === 'VERIFICATION_REQUIRED') { setSignIn(err.response.data); setError(''); return; }
      setError(err.response?.data?.error || 'This link is not valid.');
    }), [apiBase]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const back = (e) => { setCtx(null); setSignIn(e.detail); };
    window.addEventListener(COMMITTEE_SIGN_IN_EVENT, back);
    return () => window.removeEventListener(COMMITTEE_SIGN_IN_EVENT, back);
  }, []);
  const signOut = async () => {
    try { await client.delete(`${apiBase}/session`); } catch { /* signed out below either way */ }
    setCtx(null); setSignIn(null);
    await load();
  };

  const title = 'Selection stage';
  const wrap = (children) => <div style={{ maxWidth: 960, margin: '0 auto' }}>{children}</div>;
  if (signIn?.method === 'microsoft') return <MicrosoftSignIn apiBase={apiBase} title={title} info={signIn} onSignedIn={load} />;
  if (signIn) return <CodeSignIn apiBase={apiBase} title={title} info={signIn} onSignedIn={load} />;
  if (error && !ctx) return wrap(<><PageHeader title={title} /><Alert type="info" message={error} /></>);
  if (!ctx) return wrap(<><Skeleton width={260} height={22} style={{ marginBottom: 12 }} /><Skeleton width="100%" height={200} radius={6} /></>);
  if (ctx.signingOnly) return wrap(<ReportSigning apiBase={apiBase} title={title} ctx={ctx} onSigned={setCtx} onSignOut={signOut} />);

  const { stage, vacancy, candidates } = ctx;
  const done = candidates.filter((c) => c.submitted || c.absent).length;
  return wrap(
    <>
      <PageHeader
        title={`${stage.name} - ${vacancy?.jobRef ? `${vacancy.jobRef} ` : ''}${vacancy?.title || ''}`}
        subtitle={`Hi ${ctx.name}. Record each candidate's ${stage.kind === 'FitUnfit' ? 'result - fit or unfit' : 'mark out of 100'} and submit it. Only you see your ${stage.kind === 'FitUnfit' ? 'answers' : 'marks'}; HR sees the result.`}
        actions={<div style={{ display: 'flex', gap: 6 }}>
          <Button variant="ghost" onClick={load}><RefreshCw size={14} /> Refresh</Button>
          <Button variant="ghost" onClick={signOut}><LogOut size={14} /> Sign out</Button>
        </div>}
      />
      {stage.reopened && <Alert type="warning" message={`EXCO has asked for the results to be recorded again: "${stage.reopened.reason || ''}". Check and submit your marks again.`} />}
      <p style={muted}>
        {stage.scheduledAt && <>{showDateTime(stage.scheduledAt)}{stage.venue ? `, ${stage.venue}` : ''} · </>}
        {stage.ruleText} · {done} of {candidates.length} done
      </p>
      <Card style={{ padding: 0, overflow: 'hidden' }}>
        {candidates.length === 0 && <p style={{ ...muted, margin: 0, padding: 12 }}>No candidates at this stage.</p>}
        {candidates.map((c) => <CandidateRow key={c.applicationId} apiBase={apiBase} stage={stage} c={c} onSaved={setCtx} />)}
      </Card>
      <OwnHandover apiBase={apiBase} what="stage" />
    </>
  );
}
