import React, { useCallback, useEffect, useState } from 'react';
import { ArrowRightLeft } from 'lucide-react';
import client from '../../models/panelClient';
import Button from '../Button';
import Alert from '../Alert';
import Modal from '../Modal';
import { showDateTime } from '../../utils/dates';

// On a committee member's, panelist's or assessor's own link (17 Dec 2026;
// backend seatHandoverService.linkHandlers): "Can't continue?" - they name
// who should take their place and why, and HR approves it. While it waits
// they carry on as before and can withdraw it; once approved their link
// closes (410 SEAT_HANDED_OVER) and the person taking over is emailed theirs.

const field = { padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', fontFamily: 'inherit', fontSize: 15, width: '100%', boxSizing: 'border-box' };
const muted = { fontSize: 13, color: 'var(--color-text-muted)' };
const MIN_REASON = 10;

export default function OwnHandover({ apiBase, withTitle = false, what = 'committee' }) {
  const [pending, setPending] = useState(undefined);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', title: '', reason: '', externalReason: '' });
  const [needsExternal, setNeedsExternal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const load = useCallback(() => client.get(`${apiBase}/handover`)
    .then((res) => setPending(res.data.handover))
    .catch(() => setPending(null)), [apiBase]);
  useEffect(() => { load(); }, [load]);

  const send = async () => {
    setBusy(true); setError('');
    try {
      const res = await client.post(`${apiBase}/handover`, {
        name: form.name, email: form.email, reason: form.reason,
        ...(withTitle ? { title: form.title } : {}),
        ...(needsExternal ? { externalReason: form.externalReason } : {})
      });
      setPending(res.data.handover);
      setMessage(res.data.message);
      setOpen(false);
    } catch (err) {
      if (err.response?.data?.code === 'EXTERNAL_REASON_REQUIRED') setNeedsExternal(true);
      setError(err.response?.data?.error || 'That did not work - please try again');
    } finally {
      setBusy(false);
    }
  };
  const withdraw = async () => {
    setBusy(true); setError('');
    try {
      const res = await client.delete(`${apiBase}/handover`);
      setPending(null);
      setMessage(res.data.message);
    } catch (err) {
      setError(err.response?.data?.error || 'That did not work - please try again');
    } finally {
      setBusy(false);
    }
  };

  if (pending === undefined) return null;
  const ready = form.name.trim().length >= 2 && form.email.includes('@') && form.reason.trim().length >= MIN_REASON
    && (!needsExternal || form.externalReason.trim().length >= MIN_REASON);
  const input = (key, label, props = {}) => (
    <label style={{ display: 'block', marginBottom: 10 }}>
      <span style={{ display: 'block', ...muted, marginBottom: 4 }}>{label}</span>
      {props.rows
        ? <textarea aria-label={label} rows={props.rows} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} style={field} />
        : <input aria-label={label} type={props.type || 'text'} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} style={field} />}
      {props.hint && <span style={muted}>{props.hint}</span>}
    </label>
  );
  return (
    <div style={{ marginTop: 20 }}>
      {message && <Alert type="success" message={message} />}
      {!open && <Alert type="error" message={error} />}
      {pending ? (
        <div style={{ background: 'var(--color-warning-light)', borderRadius: 'var(--radius-sm)', padding: '10px 12px' }}>
          <p style={{ margin: '0 0 6px', fontSize: 14 }}>
            You asked {showDateTime(pending.createdAt)} for <strong>{pending.name}</strong> to take your place. HR is looking at it -
            please carry on until you hear from us.
          </p>
          <Button variant="secondary" onClick={withdraw} loading={busy}>Withdraw my request</Button>
        </div>
      ) : (
        <p style={muted}>
          Can't continue on this {what}?{' '}
          <Button variant="ghost" onClick={() => { setOpen(true); setError(''); }} style={{ padding: '2px 8px' }}>
            <ArrowRightLeft size={13} /> Hand over my place
          </Button>
        </p>
      )}
      {open && (
        <Modal title="Hand over my place" onClose={() => setOpen(false)} maxWidth={520}
          footer={(
            <>
              <Button variant="secondary" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
              <Button onClick={send} loading={busy} disabled={!ready}>Send to HR</Button>
            </>
          )}>
          <Alert type="error" message={error} />
          <p style={{ ...muted, marginTop: 0 }}>
            Name who should take your place. HR approves it first; until then carry on as before. What you have submitted stays and counts;
            anything you have only started is passed on for them to do.
          </p>
          {input('name', 'Who should take your place')}
          {input('email', 'Their email', { type: 'email' })}
          {withTitle && input('title', 'Their job title')}
          {needsExternal && input('externalReason', 'Why someone from outside UCAA', { rows: 2 })}
          {input('reason', 'Why you can\'t continue', { rows: 3, hint: '10 characters or more.' })}
        </Modal>
      )}
    </div>
  );
}
