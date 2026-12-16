import React, { useState } from 'react';
import { ArrowRightLeft, Check, X, Undo2 } from 'lucide-react';
import staffClient from '../models/staffApiClient';
import { useAuth } from '../models/AuthContext';
import Modal from './Modal';
import Button from './Button';
import Alert from './Alert';
import ReasonDialog from './ReasonDialog';
import DirectoryPersonField from './DirectoryPersonField';
import { searchDirectory } from '../models/directorySearch';
import { useReportError } from './ErrorDialog';
import { inputStyle, sectionLabel, hintText, chipStyle } from './interviews/formStyles';
import { showDate, showDateTime } from '../utils/dates';

// Handing over a place on a shortlisting committee, an interview panel or a
// cut-off stage's assessors (17 Dec 2026; backend services/seatHandoverService.js).
// A Senior HR Officer+ asks for a member who can't go on, or the member
// asks on their link; a Principal HR Officer+ who didn't ask approves -
// or, asking themselves, approves at once. What the member submitted stays
// and counts; the substitute takes the rest, and the chair's or secretary's
// role with the seat.

const ROLE_RANK = { HR_Officer: 1, Senior_HR_Officer: 2, Principal_HR_Officer: 3, Manager: 4, Director: 5 };
const MIN_REASON = 10;
const STATUS = { Pending: 'waiting for approval', Approved: 'approved', Rejected: 'refused', Withdrawn: 'withdrawn' };

function roleOf(seat) {
  return seat.isChair ? ' (chair)' : seat.isSecretary ? ' (secretary)' : '';
}

/** The form: whose place, who takes it, why. */
export function HandoverDialog({ kind, seats, seat: fixed, internalDomains = [], canApprove, onClose, onDone }) {
  const [form, setForm] = useState({ seatId: fixed?.id || '', name: '', email: '', title: '', externalReason: '', reason: '', picked: false, approveNow: canApprove });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [directoryDown, setDirectoryDown] = useState(false);
  const reportError = useReportError();
  const domain = form.email.includes('@') ? form.email.split('@').pop().trim().toLowerCase() : '';
  const external = Boolean(domain) && internalDomains.length > 0 && !internalDomains.includes(domain);
  const ready = form.seatId && form.name.trim().length >= 2 && form.email.includes('@') && form.reason.trim().length >= MIN_REASON
    && (!external || form.externalReason.trim().length >= MIN_REASON);

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const { data } = await staffClient.post('/api/seat-handovers', {
        kind, seatId: Number(form.seatId), name: form.name, email: form.email, reason: form.reason,
        ...(kind === 'Interview' ? { title: form.title } : {}),
        ...(external ? { externalReason: form.externalReason } : {}),
        approveNow: Boolean(canApprove && form.approveNow)
      });
      onDone(data.message);
    } catch (err) {
      setError(reportError(err, 'The handover could not be saved'));
    } finally {
      setBusy(false);
    }
  };

  const label = (text) => <span style={{ display: 'block', fontSize: 14, color: 'var(--color-text-muted)', marginBottom: 6 }}>{text}</span>;
  return (
    <Modal title="Hand over a place" onClose={onClose} maxWidth={560}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={submit} loading={busy} disabled={!ready}>
            {canApprove && form.approveNow ? 'Hand over now' : 'Send for approval'}
          </Button>
        </>
      )}>
      <Alert type="error" message={error} />
      <p style={{ ...hintText, marginTop: 0 }}>
        For someone who can't go on. What they have submitted stays and counts, credited to them; anything they only started is dropped.
        The person taking over gets the rest - and the chair's or secretary's role with the place - and is emailed their link.
      </p>
      {fixed ? (
        <p style={{ fontSize: 14 }}>Place of <strong>{fixed.name}</strong>{roleOf(fixed)}</p>
      ) : (
        <label style={{ display: 'block', marginBottom: 12 }}>
          {label('Whose place')}
          <select aria-label="Whose place" value={form.seatId} onChange={(e) => setForm({ ...form, seatId: e.target.value })} style={{ ...inputStyle, width: '100%' }}>
            <option value="">Choose</option>
            {seats.map((s) => <option key={s.id} value={s.id}>{s.name}{roleOf(s)}</option>)}
          </select>
        </label>
      )}
      <DirectoryPersonField label="Taking over" required value={form.name} picked={form.picked}
        search={searchDirectory} unavailable={directoryDown} onUnavailable={() => setDirectoryDown(true)}
        hint={directoryDown ? 'The UCAA directory can\'t be searched here - type the name and email.' : 'Start typing to pick someone from UCAA, or type the name of someone from outside.'}
        onType={(name) => setForm((f) => ({ ...f, name, ...(f.picked ? { email: '', picked: false } : {}) }))}
        onPick={(p) => setForm((f) => ({ ...f, name: p.name, email: p.email, picked: true, externalReason: '', title: p.jobTitle || f.title }))} />
      <label style={{ display: 'block', marginBottom: 12 }}>
        {label('Their email')}
        <input aria-label="Their email" type="email" value={form.email} disabled={form.picked}
          onChange={(e) => setForm({ ...form, email: e.target.value })} style={{ ...inputStyle, width: '100%', boxSizing: 'border-box' }} />
      </label>
      {kind === 'Interview' && (
        <label style={{ display: 'block', marginBottom: 12 }}>
          {label('Their job title')}
          <input aria-label="Their job title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} style={{ ...inputStyle, width: '100%', boxSizing: 'border-box' }} />
        </label>
      )}
      {external && (
        <label style={{ display: 'block', marginBottom: 12 }}>
          {label('Why someone from outside UCAA')}
          <textarea aria-label="Why someone from outside UCAA" rows={2} value={form.externalReason}
            onChange={(e) => setForm({ ...form, externalReason: e.target.value })} style={{ ...inputStyle, width: '100%', boxSizing: 'border-box' }} />
        </label>
      )}
      <label style={{ display: 'block', marginBottom: 12 }}>
        {label('Why the place is handed over')}
        <textarea aria-label="Why the place is handed over" rows={3} value={form.reason}
          onChange={(e) => setForm({ ...form, reason: e.target.value })} style={{ ...inputStyle, width: '100%', boxSizing: 'border-box' }} />
        <span style={hintText}>10 characters or more - kept in the vacancy's history.</span>
      </label>
      {canApprove && (
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 14 }}>
          <input type="checkbox" checked={form.approveNow} onChange={(e) => setForm({ ...form, approveNow: e.target.checked })} />
          Approve now (untick to send it to another Principal HR Officer)
        </label>
      )}
    </Modal>
  );
}

/**
 * Under a member list: the handovers asked for (approve, refuse, withdraw),
 * who handed over, and "Hand over a place". open: whether places can be
 * handed over at this stage.
 */
export default function SeatHandovers({ kind, seats = [], former = [], handovers = [], staffRole, internalDomains, open, onChanged, noun = 'member' }) {
  const { staff: user } = useAuth() || {};
  const rank = ROLE_RANK[staffRole] || 0;
  const canAsk = rank >= ROLE_RANK.Senior_HR_Officer;
  const canApprove = rank >= ROLE_RANK.Principal_HR_Officer;
  const [asking, setAsking] = useState(false);
  const [refusing, setRefusing] = useState(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const reportError = useReportError();
  const pending = handovers.filter((h) => h.status === 'Pending');
  const decided = handovers.filter((h) => h.status !== 'Pending');
  const nameOf = (id) => seats.find((s) => s.id === id)?.name || former.find((s) => s.id === id)?.name || 'another ' + noun;

  const act = async (fn, done) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const { data } = await fn();
      setMessage(done || data.message);
      onChanged?.();
    } catch (err) {
      setError(reportError(err, 'That could not be done'));
    } finally {
      setBusy(false);
    }
  };

  if (!open && !handovers.length && !former.length) return null;
  return (
    <div style={{ margin: '8px 0 16px' }}>
      <Alert type="success" message={message} />
      <Alert type="error" message={error} />
      {former.length > 0 && (
        <p style={{ ...hintText, margin: '4px 0' }}>
          <strong>Handed over:</strong>{' '}
          {former.map((f) => `${f.name}${roleOf(f)} to ${nameOf(f.replacedById)} on ${showDate(f.replacedAt)}`).join('; ')}.
          {' '}What they submitted still counts.
        </p>
      )}
      {pending.map((h) => {
        const mine = h.requestedById && h.requestedById === user?.id;
        return (
          <div key={h.id} style={{ background: 'var(--color-warning-light)', borderRadius: 'var(--radius-sm)', padding: '8px 12px', margin: '8px 0' }}>
            <span style={sectionLabel}>Handover waiting for approval</span>
            <p style={{ fontSize: 14, margin: '0 0 4px' }}>
              <strong>{h.fromName}</strong>'s place to <strong>{h.name}</strong> ({h.email}{h.title ? `, ${h.title}` : ''})
            </p>
            <p style={{ ...hintText, margin: '0 0 6px' }}>
              Asked by {h.requestedVia === 'Link' ? `${h.fromName}, on their link` : h.requestedBy || 'HR'} {showDateTime(h.createdAt)}: {h.reason}
              {h.externalReason ? ` From outside UCAA: ${h.externalReason}` : ''}
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {canApprove && !mine && (
                <>
                  <button type="button" style={chipStyle(true)} disabled={busy}
                    onClick={() => act(() => staffClient.patch(`/api/seat-handovers/${h.id}/approve`))}><Check size={12} /> Approve</button>
                  <button type="button" style={chipStyle(false)} disabled={busy} onClick={() => setRefusing(h)}><X size={12} /> Refuse</button>
                </>
              )}
              {mine && (
                <button type="button" style={chipStyle(false)} disabled={busy}
                  onClick={() => act(() => staffClient.delete(`/api/seat-handovers/${h.id}`))}><Undo2 size={12} /> Withdraw</button>
              )}
              {!canApprove && !mine && <span style={hintText}>A Principal HR Officer or above approves it.</span>}
              {canApprove && mine && <span style={hintText}>You asked for it, so another Principal HR Officer or above approves it.</span>}
            </div>
          </div>
        );
      })}
      {decided.length > 0 && (
        <details style={{ margin: '4px 0' }}>
          <summary style={{ ...hintText, cursor: 'pointer' }}>Earlier handover requests ({decided.length})</summary>
          <ul style={{ ...hintText, margin: '4px 0', paddingLeft: 18 }}>
            {decided.map((h) => (
              <li key={h.id}>
                {h.fromName} to {h.name}: {STATUS[h.status]}{h.decidedBy ? ` by ${h.decidedBy}` : ''}{h.decidedAt ? ` ${showDate(h.decidedAt)}` : ''}
                {h.decisionReason ? ` - ${h.decisionReason}` : ''}
              </li>
            ))}
          </ul>
        </details>
      )}
      {open && canAsk && seats.length > 0 && (
        <Button variant="secondary" onClick={() => setAsking(true)} disabled={busy}><ArrowRightLeft size={14} /> Hand over a place</Button>
      )}
      {asking && (
        <HandoverDialog kind={kind} seats={seats.filter((s) => !pending.some((h) => h.fromId === s.id))} internalDomains={internalDomains}
          canApprove={canApprove} onClose={() => setAsking(false)}
          onDone={(msg) => { setAsking(false); setMessage(msg); onChanged?.(); }} />
      )}
      {refusing && (
        <ReasonDialog title="Refuse the handover" intro={`${refusing.fromName} keeps their place${refusing.requestedVia === 'Link' ? ' and is emailed your reason' : ''}.`}
          confirmLabel="Refuse" danger minLength={MIN_REASON} onClose={() => setRefusing(null)}
          onSubmit={async (reason) => {
            await staffClient.patch(`/api/seat-handovers/${refusing.id}/reject`, { reason });
            setRefusing(null);
            setMessage('The handover was refused.');
            onChanged?.();
          }} />
      )}
    </div>
  );
}
