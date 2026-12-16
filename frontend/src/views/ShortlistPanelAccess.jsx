import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, CheckCircle2, Circle, Crown, Gavel, Search, FileText, LogOut, BellRing } from 'lucide-react';
import client, { COMMITTEE_SIGN_IN_EVENT } from '../models/panelClient';
import PageHeader from '../components/PageHeader';
import Card from '../components/Card';
import Button from '../components/Button';
import Alert from '../components/Alert';
import TextArea from '../components/TextArea';
import Skeleton from '../components/Skeleton';
import StatusBadge from '../components/StatusBadge';
import { useConfirm } from '../components/ConfirmDialog';
import { essentialOptions, desirableLabels, desirableValues, ratingLabel, formatPoints, BAND_LABELS, CONSENSUS_LABELS, ESSENTIAL_LABELS } from '../utils/shortlistCommittee';
import Pagination, { usePagination } from '../components/Pagination';
import { Chips } from '../components/workspace/ui';
import { Profile, AdvertPane, CodeSignIn, MicrosoftSignIn, ReportSigning } from '../components/panel/PanelShared';
import OwnHandover from '../components/panel/OwnHandover';
import { showDateTime } from '../utils/dates';
import { CriteriaEditor } from '../components/ShortlistCommittee';
import SheetLock from '../components/SheetLock';

// Public page - a shortlisting committee member's private link (no account;
// committee members are never HR staff). They rate each applicant assigned
// to them on the vacancy's criteria - essential ones Met / Not met (sharing
// 70 points), desirable ones 0-5 (sharing 30) - blind to the rest of the
// committee, and can change any rating until they submit. At moderation
// (the joint review) every member sees everyone's scores and the disputed
// items. Since 16 Dec 2026 it runs in two phases: a discussion, in which any
// member whose vote counts - the chair too - may change it with a reason and
// nobody rules; then, once the chair ends it, the chair's rulings on what is
// still split (a ruling can be withdrawn, which reopens the discussion). "What
// needs you" at the top and amber tab counts say what is waiting for them. Exercises closed before 3 Dec 2026
// were scored Met / Partly met / Not met and 1-5. A large pool means
// hundreds of applicants per member, so the list is searched, filtered and
// paged; prev/next walk the list as it was filtered when the applicant was
// opened. See backend shortlistPanelController.js.

const muted = { fontSize: 13, color: 'var(--color-text-muted)' };
const choice = (active) => ({
  padding: '6px 12px', borderRadius: 'var(--radius-sm)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 600,
  border: `1px solid ${active ? 'var(--color-primary)' : 'var(--color-border)'}`,
  background: active ? 'var(--color-primary)' : 'var(--color-bg)', color: active ? '#fff' : 'var(--color-text)'
});

const FILTERS = {
  all: () => true,
  todo: (a) => !a.complete,
  done: (a) => a.complete && !a.conflict,
  conflict: (a) => a.conflict,
  calibration: (a) => a.calibration
};


function RatingSheet({ token, applicant, points, onSaved, onNext }) {
  const scoring = applicant.scoring || 2;
  const confirm = useConfirm();
  const [values, setValues] = useState(applicant.ratings);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [standingDown, setStandingDown] = useState(false);
  const [reason, setReason] = useState('');
  useEffect(() => { setValues(applicant.ratings); setError(''); setStandingDown(false); }, [applicant]);

  const set = (id, patch) => setValues({ ...values, [id]: { ...values[id], ...patch } });

  const save = async (andNext) => {
    setError(''); setSaving(true);
    try {
      const ratings = applicant.criteria.filter((c) => values[c.id]?.value != null)
        .map((c) => ({ criterionId: c.id, value: values[c.id].value, comment: values[c.id].comment || '' }));
      await client.put(`/api/shortlist-panel/${token}/applicants/${applicant.applicationId}/ratings`, { ratings });
      await onSaved();
      if (andNext) onNext();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not save your ratings');
    } finally {
      setSaving(false);
    }
  };

  const standDown = async () => {
    if (!(await confirm('Stand down for this applicant? Any ratings you gave them are cleared.', { title: 'Conflict of interest', confirmLabel: 'Stand down', danger: true }))) return;
    setError(''); setSaving(true);
    try {
      await client.post(`/api/shortlist-panel/${token}/applicants/${applicant.applicationId}/conflict`, { reason });
      await onSaved();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not record that');
    } finally {
      setSaving(false);
    }
  };

  if (applicant.conflict) {
    return <Card><Alert type="info" message={`You stood down for this applicant: ${applicant.conflict.reason}`} /></Card>;
  }

  return (
    <Card>
      <h3 style={{ marginTop: 0 }}>Your ratings</h3>
      <Alert type="error" message={error} />
      {applicant.criteria.map((c) => {
        const v = values[c.id] || {};
        return (
          <fieldset key={c.id} disabled={!applicant.editable} style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', padding: '10px 12px', margin: '0 0 10px' }}>
            <legend style={{ fontSize: 14, fontWeight: 600, padding: '0 4px' }}>
              {c.label} <span style={{ ...muted, fontWeight: 400 }}>· {c.kind}{points?.[c.id] != null ? ` · ${formatPoints(points[c.id])} points` : ''}</span>
            </legend>
            {c.reference && (
              <div style={{ ...muted, marginBottom: 6 }}>
                {c.reference.source}: {c.reference.detail}{c.reference.met === false ? ' (flagged)' : ''}
              </div>
            )}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {c.kind === 'Essential'
                ? essentialOptions(scoring).map((o) => (
                  <button key={o.value} type="button" aria-pressed={v.value === o.value} style={choice(v.value === o.value)} onClick={() => set(c.id, { value: o.value })}>{o.label}</button>
                ))
                : desirableValues(scoring).map((n) => (
                  <button key={n} type="button" aria-pressed={v.value === n} aria-label={`${n} - ${desirableLabels(scoring)[n]}`} title={desirableLabels(scoring)[n]}
                    style={choice(v.value === n)} onClick={() => set(c.id, { value: n })}>{n}</button>
                ))}
            </div>
            {c.kind === 'Desirable' && (
              <div style={{ ...muted, marginTop: 4 }}>
                {v.value != null ? `${v.value} - ${desirableLabels(scoring)[v.value]}. ` : ''}
                {scoring === 1 ? '1 poor to 5 outstanding.' : '0 = not held, 1 very weak to 5 excellent.'}
              </div>
            )}
            <input aria-label={`Comment on ${c.label}`} placeholder={c.kind === 'Essential' && v.value === 0 ? 'Why is it not met? (required)' : 'Comment (optional)'}
              value={v.comment || ''} onChange={(e) => set(c.id, { comment: e.target.value })}
              style={{ marginTop: 8, width: '100%', padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', fontFamily: 'inherit', fontSize: 13, boxSizing: 'border-box' }} />
          </fieldset>
        );
      })}
      {applicant.editable && (
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button variant="secondary" onClick={() => save(false)} loading={saving}>Save</Button>
            <Button onClick={() => save(true)} loading={saving}>Save and next <ChevronRight size={14} /></Button>
            <Button variant="ghost" onClick={() => setStandingDown(!standingDown)}>I have a conflict of interest</Button>
          </div>
          {standingDown && (
            <div style={{ marginTop: 12 }}>
              <TextArea label="Why you should not rate this applicant" required value={reason} onChange={(e) => setReason(e.target.value)} />
              <Button variant="danger" onClick={standDown} disabled={reason.trim().length < 3} loading={saving}>Stand down</Button>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

// One disputed item, as a member sees it at the joint review: every
// member's vote, the changes made so far, and - for a member whose vote
// counts - changing their own vote with a reason (scoring 2).
function ReviseVote({ token, d, item, onChanged }) {
  const [value, setValue] = useState(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);
  const other = item.myVote === 2 ? 0 : 2;
  const save = async () => {
    setError(''); setSaving(true);
    try {
      await client.put(`/api/shortlist-panel/${token}/applicants/${d.applicationId}/revise`, { criterionId: item.criterionId, value, reason });
      setOpen(false); setReason(''); setValue(null);
      await onChanged('Your vote has been changed.');
    } catch (err) {
      setError(err.response?.data?.error || 'Could not change your vote');
    } finally {
      setSaving(false);
    }
  };
  if (!open) {
    return (
      <p style={{ fontSize: 13, margin: '6px 0' }}>
        Your own vote, as a member: <strong>{ESSENTIAL_LABELS[item.myVote] || 'none'}</strong>{' '}
        <Button variant="ghost" style={{ padding: '2px 10px', fontSize: 13 }} onClick={() => { setOpen(true); setValue(other); }}>Change my vote</Button>
      </p>
    );
  }
  return (
    <div style={{ margin: '8px 0', padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)' }}>
      <Alert type="error" message={error} />
      <div style={{ display: 'flex', gap: 6, marginBottom: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <span style={{ fontSize: 13 }}>Change my vote to</span>
        {[[2, 'Met'], [0, 'Not met']].filter(([v]) => v !== item.myVote).map(([v, label]) => (
          <button key={v} type="button" aria-pressed={value === v} style={choice(value === v)} onClick={() => setValue(v)}>{label}</button>
        ))}
      </div>
      <TextArea label="Why you are changing your vote (kept with the change)" required value={reason} onChange={(e) => setReason(e.target.value)} />
      <div style={{ display: 'flex', gap: 8 }}>
        <Button onClick={save} disabled={value == null || reason.trim().length < 10} loading={saving}>Change my vote</Button>
        <Button variant="ghost" onClick={() => setOpen(false)} disabled={saving}>Cancel</Button>
      </div>
    </div>
  );
}

// The joint review's phase (16 Dec 2026), at the top of "Disputed items":
// step 1, the discussion - every member, the chair included, may change their
// own vote and nobody rules; step 2, the chair's rulings on what is still
// split, once the chair ends the discussion. The chair ends it (or reopens
// it) here.
function ReviewPhase({ token, review, onChanged }) {
  const confirm = useConfirm();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!review) return null;
  const act = async (work, ok) => {
    setError(''); setBusy(true);
    try { await work(); await onChanged(ok); } catch (err) { setError(err.response?.data?.error || 'That did not work'); } finally { setBusy(false); }
  };
  const end = async () => {
    const n = review.stillSplit;
    if (!(await confirm(
      `${n ? `${n} item${n === 1 ? ' is' : 's are'} still split. ` : ''}Once the discussion ends, nobody - you included - can change their vote, and you rule on whatever is still split. Every member is emailed. You can reopen the discussion later if you need to.`,
      { title: 'End the discussion', confirmLabel: 'End the discussion' }
    ))) return;
    act(() => client.post(`/api/shortlist-panel/${token}/rulings/start`), 'The discussion has ended. Rule on what is still split below.');
  };
  const reopen = async () => {
    if (!(await confirm('Reopen the discussion? Members can change their votes again on the items still split; rulings already made stand. Every member is emailed.', { title: 'Reopen the discussion', confirmLabel: 'Reopen the discussion' }))) return;
    act(() => client.delete(`/api/shortlist-panel/${token}/rulings/start`), 'The discussion is open again.');
  };
  const discussion = review.phase === 'discussion';
  const step = (n, label, on) => (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 999, fontSize: 13, fontWeight: 600,
      background: on ? 'var(--color-primary)' : 'var(--color-bg-subtle)', color: on ? '#fff' : 'var(--color-text-muted)'
    }}>{n}. {label}</span>
  );
  return (
    <Card style={{ marginBottom: 12, borderLeft: `4px solid ${discussion ? 'var(--color-primary)' : 'var(--color-warning)'}` }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 8 }}>
        {step(1, 'Discussion - votes can change', discussion)}
        <ChevronRight size={14} color="var(--color-text-muted)" />
        {step(2, 'Chair\'s rulings - votes closed', !discussion)}
      </div>
      <Alert type="error" message={error} />
      {discussion ? (
        <p style={{ margin: 0, fontSize: 14 }}>
          <strong>The committee is discussing the items below.</strong> Any member whose vote counts - the chair too - can change it, giving a reason.
          Nobody rules yet. {review.canEndDiscussion
            ? 'When the discussion is done, end it here and rule on whatever is still split.'
            : 'The chair ends the discussion and then rules on whatever is still split; after that votes can\'t change.'}
        </p>
      ) : (
        <p style={{ margin: 0, fontSize: 14 }}>
          <strong>The discussion has ended</strong>{review.rulingStartedBy ? ` (${review.rulingStartedBy}` : ''}{review.rulingStartedAt ? `, ${showDateTime(review.rulingStartedAt)})` : review.rulingStartedBy ? ')' : ''}.
          Votes can no longer be changed. {!review.stillSplit
            ? 'Every disputed item is now settled.'
            : review.canReopenDiscussion ? 'Rule on each item still split below, with the committee\'s reason.' : 'The chair is ruling on the items still split.'}
        </p>
      )}
      {review.lastWithdrawal && (
        <p style={{ ...muted, margin: '8px 0 0' }}>
          Latest: {review.lastWithdrawal.by} withdrew a ruling{review.lastWithdrawal.at ? ` on ${showDateTime(review.lastWithdrawal.at)}` : ''} - &quot;{review.lastWithdrawal.reason}&quot;.
        </p>
      )}
      {(review.canEndDiscussion || review.canReopenDiscussion) && (
        <div style={{ marginTop: 10, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {review.canEndDiscussion && <Button onClick={end} loading={busy}><Gavel size={14} /> End the discussion and rule{review.stillSplit ? ` (${review.stillSplit} still split)` : ''}</Button>}
          {review.canReopenDiscussion && <Button variant="ghost" onClick={reopen} loading={busy}>Reopen the discussion</Button>}
        </div>
      )}
    </Card>
  );
}

// The chair's ruling on one item still split - only once the discussion has
// ended. Final for the committee unless the chair withdraws it.
function RulingForm({ token, d, item, onChanged }) {
  const [outcome, setOutcome] = useState(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setError(''); setSaving(true);
    try {
      await client.put(`/api/shortlist-panel/${token}/decisions`, { applicationId: d.applicationId, criterionId: item.criterionId, outcome, reason });
      await onChanged('Ruling recorded.');
    } catch (err) {
      setError(err.response?.data?.error || 'Could not record the ruling');
    } finally {
      setSaving(false);
    }
  };
  return (
    <div style={{ margin: '8px 0', padding: '10px 12px', border: '1px solid var(--color-warning)', borderRadius: 'var(--radius-sm)', background: 'var(--color-bg-subtle)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 14, marginBottom: 6 }}>
        <Gavel size={15} /> {d.role === 'acting' ? 'Your ruling, as acting chair' : 'Your ruling, as chair'}
      </div>
      <p style={{ ...muted, marginTop: 0 }}>This settles the item for the whole committee. It is kept on the record and in the shortlisting report.</p>
      <Alert type="error" message={error} />
      <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
        {[['Met', 'Rule it met'], ['NotMet', 'Rule it not met']].map(([value, label]) => (
          <button key={value} type="button" aria-pressed={outcome === value} style={choice(outcome === value)} onClick={() => setOutcome(value)}>{label}</button>
        ))}
      </div>
      <TextArea label="The committee's reason" required value={reason} onChange={(e) => setReason(e.target.value)} />
      <Button onClick={save} disabled={!outcome || reason.trim().length < 3} loading={saving}><Gavel size={14} /> Record ruling</Button>
    </div>
  );
}

// A recorded ruling, with "Withdraw ruling" for whoever made it (or rules on
// that applicant): the ruling is kept on the record, the item is split again
// and the discussion reopens for everyone.
function RecordedRuling({ token, d, item, onChanged }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const withdraw = async () => {
    setError(''); setSaving(true);
    try {
      await client.post(`/api/shortlist-panel/${token}/decisions/withdraw`, { applicationId: d.applicationId, criterionId: item.criterionId, reason });
      await onChanged('Ruling withdrawn - the item is split again and the discussion is open.');
    } catch (err) {
      setError(err.response?.data?.error || 'Could not withdraw the ruling');
    } finally {
      setSaving(false);
    }
  };
  return (
    <div style={{ fontSize: 13, margin: '6px 0' }}>
      <StatusBadge status={item.decision.outcome === 'Met' ? 'Passed' : 'NotQualified'} label={item.decision.outcome === 'Met' ? 'Ruled met' : 'Ruled not met'} />
      {' '}{item.decision.reason} <span style={muted}>- {item.decision.by}{item.decision.at ? `, ${showDateTime(item.decision.at)}` : ''}</span>
      {d.canRule && !open && (
        <Button variant="ghost" style={{ padding: '2px 10px', fontSize: 13, marginLeft: 6 }} onClick={() => setOpen(true)}>Withdraw ruling</Button>
      )}
      {open && (
        <div style={{ marginTop: 8, padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)' }}>
          <p style={{ ...muted, marginTop: 0 }}>Withdrawing keeps this ruling on the record, makes the item split again and reopens the discussion for everyone. Every member is emailed.</p>
          <Alert type="error" message={error} />
          <TextArea label="Why you are withdrawing it (kept on the record)" required value={reason} onChange={(e) => setReason(e.target.value)} />
          <div style={{ display: 'flex', gap: 8 }}>
            <Button variant="danger" onClick={withdraw} disabled={reason.trim().length < 10} loading={saving}>Withdraw ruling</Button>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={saving}>Cancel</Button>
          </div>
        </div>
      )}
    </div>
  );
}

const itemState = (item) => (item.decision ? 'ruled' : item.agreed ? 'agreed' : 'split');
const STATE_CHIP = {
  split: { label: 'Still split', bg: 'var(--color-warning)', fg: '#fff' },
  agreed: { label: 'Agreed at the review', bg: 'var(--color-bg-subtle)', fg: 'var(--color-text)' },
  ruled: { label: 'Ruled', bg: 'var(--color-bg-subtle)', fg: 'var(--color-text)' }
};

function Disputes({ token, disputes, review, onChanged }) {
  if (disputes.length === 0) return <Alert type="success" message="Nothing is in dispute - the exercise can be closed." />;
  const phase = review?.phase || 'rulings';
  return (
    <>
      <ReviewPhase token={token} review={review} onChanged={onChanged} />
      {disputes.map((d) => (
        <Card key={d.applicationId}>
          <h3 style={{ marginTop: 0 }}>{d.candidateName}</h3>
          {!d.canRule && d.role === 'chair' && (
            <Alert type="info" message={d.actingChair
              ? `You stood down from this applicant, so ${d.actingChair} is ruling on it in your place.`
              : 'You stood down from this applicant - HR will name an acting chair to rule on it.'} />
          )}
          {d.canRule && d.chairConflicted && <Alert type="info" message="The chair stood down from this applicant - HR has asked you to rule in their place." />}
          {d.items.map((item) => {
            const criterion = { kind: 'Essential' };
            const state = itemState(item);
            const chip = STATE_CHIP[state];
            return (
              <div key={item.criterionId} style={{ borderTop: '1px solid var(--color-border)', paddingTop: 10, marginTop: 10 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <strong style={{ flex: 1 }}>{item.label}</strong>
                  <span style={{ fontSize: 12, fontWeight: 600, padding: '2px 8px', borderRadius: 999, background: chip.bg, color: chip.fg }}>{chip.label}</span>
                </div>
                <ul style={{ fontSize: 13, paddingLeft: 18 }}>
                  {item.ratings.map((r) => <li key={r.name}>{r.name}: {ratingLabel(criterion, r.value)}{r.comment ? ` - "${r.comment}"` : ''}</li>)}
                </ul>
                {((item.history || []).length > 0 || (item.withdrawn || []).length > 0) && (
                  <div style={{ ...muted, marginBottom: 6 }}>
                    {(item.history || []).map((h) => (
                      <div key={`${h.name}-${h.at}`}>
                        {h.name} changed their vote: {ratingLabel(criterion, h.from)} to {ratingLabel(criterion, h.to)} - &quot;{h.reason}&quot; ({showDateTime(h.at)})
                      </div>
                    ))}
                    {(item.withdrawn || []).map((w) => (
                      <div key={`${w.withdrawnBy}-${w.withdrawnAt}`}>
                        {w.by} ruled it {w.outcome === 'Met' ? 'met' : 'not met'} (&quot;{w.reason}&quot;); {w.withdrawnBy} withdrew that ruling - &quot;{w.withdrawnReason}&quot;{w.withdrawnAt ? ` (${showDateTime(w.withdrawnAt)})` : ''}
                      </div>
                    ))}
                  </div>
                )}
                {state === 'ruled' && <RecordedRuling token={token} d={d} item={item} onChanged={onChanged} />}
                {state === 'agreed' && (
                  <p style={{ fontSize: 13 }}>
                    <StatusBadge status={item.agreed === 'Met' ? 'Passed' : 'NotQualified'} label={item.agreed === 'Met' ? 'Agreed met at the review' : 'Agreed not met at the review'} />
                  </p>
                )}
                {state === 'split' && phase === 'discussion' && item.canRevise && <ReviseVote token={token} d={d} item={item} onChanged={onChanged} />}
                {state === 'split' && phase === 'discussion' && !item.canRevise && item.myVote == null && (
                  <p style={muted}>Your vote doesn&apos;t count on this applicant, so there is nothing for you to change.</p>
                )}
                {state === 'split' && phase === 'rulings' && (
                  d.canRule
                    ? <RulingForm token={token} d={d} item={item} onChanged={onChanged} />
                    : <p style={muted}>Votes are closed. Waiting for the {d.actingChair ? 'acting chair' : 'chair'}&apos;s ruling.</p>
                )}
              </div>
            );
          })}
        </Card>
      ))}
    </>
  );
}

// "What needs you" (16 Dec 2026): what is waiting for this member, at the
// top of their link - the same list their daily reminder email carries.
// Each item opens the tab it is done on.
function NeedsYou({ pending, onOpen }) {
  if (!pending) return null;
  if (pending.length === 0) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', marginBottom: 16, borderRadius: 'var(--radius-sm)', background: 'var(--color-bg-subtle)', fontSize: 14 }}>
        <CheckCircle2 size={16} color="var(--color-accent)" /> Nothing is waiting for you right now. We&apos;ll email you if that changes.
      </div>
    );
  }
  return (
    <div role="status" style={{ marginBottom: 16, padding: '12px 14px', borderRadius: 'var(--radius-sm)', border: '2px solid var(--color-warning)', background: 'var(--color-bg)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, marginBottom: 6 }}>
        <BellRing size={17} color="var(--color-warning)" /> What needs you ({pending.length})
      </div>
      <ul style={{ margin: 0, paddingLeft: 0, listStyle: 'none' }}>
        {pending.map((p) => (
          <li key={p.key} style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: '6px 0', borderTop: '1px solid var(--color-border)' }}>
            <span style={{ flex: 1, minWidth: 220, fontSize: 14 }}>{p.text}</span>
            <Button variant="secondary" style={{ padding: '4px 12px', fontSize: 13 }} onClick={() => onOpen(p.tab)}>
              {p.tab === 'applicants' ? 'Go to my ratings' : p.tab === 'disputes' ? 'Go to disputed items' : p.key === 'close' ? 'Go to Close the exercise' : p.key === 'startReview' ? 'Go to Start the joint review' : 'Show me'} <ChevronRight size={14} />
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

// Every member's scores, from the joint review on (scoring 2): each
// applicant's result and every member's rating on every criterion.
function CommitteeScores({ token, scoring }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null);
  useEffect(() => {
    client.get(`/api/shortlist-panel/${token}/scores`)
      .then((res) => setData(res.data))
      .catch((err) => setError(err.response?.data?.error || 'Could not load the committee\'s scores'));
  }, [token]);
  const pager = usePagination(data?.applicants || []);
  if (error) return <Alert type="error" message={error} />;
  if (!data) return <Skeleton width="100%" height={200} radius={6} />;
  const cell = { padding: '8px 10px', fontVariantNumeric: 'tabular-nums' };
  return (
    <Card style={{ padding: 0, overflowX: 'auto' }}>
      <p style={{ ...muted, margin: 0, padding: '10px 12px' }}>
        Every member's ratings, now that rating has closed. {data.passMark ? `Pass mark ${data.passMark}. ` : ''}
        A disputed essential criterion earns nothing until it is settled.
      </p>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
        <thead>
          <tr style={{ background: 'var(--color-bg-subtle)', textAlign: 'left' }}>
            {['Rank', 'Applicant', 'Result', 'Essential /70', 'Desirable /30', 'Score', ''].map((h) => <th key={h} style={{ padding: '8px 10px', fontWeight: 600 }}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {pager.pageRows.map((a) => (
            <React.Fragment key={a.applicationId}>
              <tr style={{ borderTop: '1px solid var(--color-border)' }}>
                <td style={cell}>{a.band === 'Passed' ? a.rank : '—'}</td>
                <td style={{ padding: '8px 10px' }}>{a.candidateName}</td>
                <td style={{ padding: '8px 10px' }}>
                  <StatusBadge status={a.band} label={BAND_LABELS[a.band]} />
                  {a.consensus && <span style={{ ...muted, marginLeft: 6 }}>{CONSENSUS_LABELS[a.consensus]}</span>}
                </td>
                <td style={cell}>{formatPoints(a.essentialPoints)}</td>
                <td style={cell}>{formatPoints(a.desirablePoints)}</td>
                <td style={{ ...cell, fontWeight: 600 }}>{formatPoints(a.score)}</td>
                <td style={{ padding: '8px 10px' }}>
                  <button type="button" aria-label={open === a.applicationId ? 'Hide ratings' : 'Show ratings'} onClick={() => setOpen(open === a.applicationId ? null : a.applicationId)}
                    style={{ background: 'none', border: 'none', cursor: 'pointer' }}>{open === a.applicationId ? <ChevronLeft size={16} style={{ transform: 'rotate(90deg)' }} /> : <ChevronRight size={16} style={{ transform: 'rotate(90deg)' }} />}</button>
                </td>
              </tr>
              {open === a.applicationId && (
                <tr>
                  <td colSpan={7} style={{ padding: '4px 10px 12px', background: 'var(--color-bg-subtle)' }}>
                    <table style={{ borderCollapse: 'collapse', fontSize: 13, width: '100%' }}>
                      <thead>
                        <tr>
                          <th style={{ textAlign: 'left', padding: '4px 6px' }}>Criterion</th>
                          {a.raters.map((r) => <th key={r.name} style={{ textAlign: 'left', padding: '4px 6px' }}>{r.name}</th>)}
                        </tr>
                      </thead>
                      <tbody>
                        {data.criteria.map((c) => (
                          <tr key={c.id} style={{ borderTop: '1px solid var(--color-border)' }}>
                            <td style={{ padding: '4px 6px' }}>
                              {c.label} <span style={muted}>· {c.kind}{data.points?.[c.id] != null ? ` · ${formatPoints(data.points[c.id])} pts` : ''}</span>
                              {a.disputed.includes(c.id) && <strong style={{ color: 'var(--color-warning)', marginLeft: 6 }}>Disputed</strong>}
                            </td>
                            {a.raters.map((r) => <td key={r.name} style={{ padding: '4px 6px' }}>{ratingLabel(c, r.ratings[c.id], scoring)}</td>)}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </td>
                </tr>
              )}
            </React.Fragment>
          ))}
        </tbody>
      </table>
      <Pagination {...pager.props} noun="applicants" />
    </Card>
  );
}

const ADVERT_KEY = 'committee.advertShown';

const numberInput = { width: 90, padding: '6px 8px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', fontFamily: 'inherit', fontSize: 14, display: 'block' };

// Before rating (UAT, 14 Dec 2026): the secretary - the chair when there is
// none - prepares the assessment sheet and locks it; the chair then opens
// rating. HR can do both too.
function CommitteeSetup({ token, ctx, onUpdated }) {
  const confirm = useConfirm();
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const s = ctx.setup;
  const base = `/api/shortlist-panel/${token}`;
  const editable = s.canEditSheet && !s.sheetLockedAt;
  const act = async (work, done) => {
    setError(''); setMessage(''); setBusy(true);
    try {
      const res = await work();
      if (res.data?.stage) onUpdated(res.data);
      if (done) setMessage(typeof done === 'function' ? done(res.data) : done);
    } catch (err) {
      setError(err.response?.data?.error || 'That did not work');
    } finally {
      setBusy(false);
    }
  };
  const open = async () => {
    if (!(await confirm('Open rating? Applicants are given out, and every member is emailed their private link.', { title: 'Open rating', confirmLabel: 'Open rating' }))) return;
    await act(() => client.post(`${base}/open`), (d) => d.message);
    onUpdated(null);
  };
  const setting = (field, label, min, max) => (
    <label style={muted}>{label}
      {editable
        ? <input type="number" min={min} max={max} defaultValue={s[field]} style={numberInput}
          onBlur={(e) => Number(e.target.value) !== s[field] && act(() => client.patch(`${base}/sheet`, { [field]: Number(e.target.value) }), 'Saved.')} />
        : <strong style={{ display: 'block', fontSize: 14, color: 'var(--color-text)' }}>{s[field]}</strong>}
    </label>
  );
  return (
    <Card>
      <Alert type="error" message={error} />
      <Alert type="success" message={message} />
      <p style={{ ...muted, marginTop: 0 }}>
        {s.canEditSheet
          ? 'Check the assessment sheet - the criteria, their weights and how many members rate each applicant - make any changes, and lock it.'
          : 'The secretary prepares the assessment sheet and locks it.'}
        {ctx.isChair ? ' Once it is locked and the application deadline has passed, you open rating here.' : ' The chair then opens rating.'}
      </p>
      <CriteriaEditor criteria={ctx.criteria} readOnly={!editable} saving={busy}
        onSave={(criteria) => act(() => client.patch(`${base}/sheet`, { criteria }), 'Assessment sheet saved.')} />
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginBottom: 16 }}>
        {setting('ratersPerApplicant', 'Members rating each applicant', 3, 15)}
        {setting('calibrationCount', 'Calibration set (rated by everyone)', 0, 50)}
      </div>
      <SheetLock lockedAt={s.sheetLockedAt} lockedBy={s.sheetLockedBy} noun="assessment sheet" busy={busy}
        onLock={s.canEditSheet ? () => act(() => client.post(`${base}/sheet/lock`), 'Assessment sheet locked.') : null}
        onUnlock={s.canEditSheet ? () => act(() => client.delete(`${base}/sheet/lock`), 'Assessment sheet unlocked.') : null} />
      {s.canOpen && (
        <div>
          <Button onClick={open} loading={busy} disabled={s.openProblems.length > 0}>Open rating</Button>
          {s.openProblems.map((p) => <span key={p} style={{ ...muted, marginLeft: 8 }}>{p}</span>)}
        </div>
      )}
    </Card>
  );
}

// The chair and the secretary follow the committee's rating; the chair
// starts the joint review, and either closes the exercise (UAT, 14 Dec 2026).
function CommitteeSteps({ token, ctx, onChanged, onClosed }) {
  const confirm = useConfirm();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const base = `/api/shortlist-panel/${token}`;
  const act = async (work) => {
    setError(''); setBusy(true);
    try {
      return await work();
    } catch (err) {
      setError(err.response?.data?.error || 'That did not work');
      return null;
    } finally {
      setBusy(false);
    }
  };
  const startReview = async () => {
    if (!(await confirm('Close rating and start the joint review? Every member then sees the scores and the items the committee disagreed on.', { title: 'Start the joint review', confirmLabel: 'Start the joint review' }))) return;
    if (await act(() => client.post(`${base}/moderation`))) onChanged();
  };
  const close = async () => {
    if (!(await confirm('Close the exercise? The committee\'s ranking becomes final, and HR prints the shortlisting report for signature.', { title: 'Close the exercise', confirmLabel: 'Close the exercise' }))) return;
    const res = await act(() => client.post(`${base}/close`));
    if (res) onClosed(res.data?.message || 'The shortlisting exercise is closed.');
  };
  const progress = ctx.progress || [];
  return (
    <Card style={{ marginBottom: 16 }}>
      <h3 style={{ marginTop: 0 }}>The committee&apos;s progress</h3>
      <Alert type="error" message={error} />
      <ul style={{ margin: '0 0 12px', paddingLeft: 18, fontSize: 14 }}>
        {progress.map((p) => (
          <li key={p.name}>{p.name}{p.isChair ? ' (chair)' : ''}: {p.submitted ? 'submitted' : 'not submitted yet'} · {p.assigned} applicant{p.assigned === 1 ? '' : 's'}</li>
        ))}
      </ul>
      {ctx.moderation?.allowed && (
        <div>
          <Button onClick={startReview} loading={busy} disabled={ctx.moderation.pending.length > 0}>Close rating and start the joint review</Button>
          {ctx.moderation.pending.length > 0 && <span style={{ ...muted, marginLeft: 8 }}>Still to submit: {ctx.moderation.pending.join(', ')}. Ask them to submit, or ask HR to close rating.</span>}
        </div>
      )}
      {ctx.close?.allowed && (
        <div>
          <Button onClick={close} loading={busy} disabled={ctx.close.disputed.length > 0}>Close the exercise</Button>
          {ctx.close.disputed.length > 0 && (
            <span style={{ ...muted, marginLeft: 8 }}>
              {ctx.review?.phase === 'discussion'
                ? `Still split: ${ctx.close.disputed.join(', ')}. Members may settle them by changing their votes; the chair rules on what is left once the discussion ends.`
                : `The chair still has to rule on: ${ctx.close.disputed.join(', ')}.`}
            </span>
          )}
        </div>
      )}
    </Card>
  );
}

export default function ShortlistPanelAccess() {
  const { token } = useParams();
  const confirm = useConfirm();
  const [ctx, setCtx] = useState(null);
  // Set when the link needs the emailed code first (401 VERIFICATION_REQUIRED).
  const [signIn, setSignIn] = useState(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [openId, setOpenId] = useState(null);
  const [applicant, setApplicant] = useState(null);
  const [tab, setTab] = useState('applicants');
  const [submitting, setSubmitting] = useState(false);
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  // The applicants prev/next walk: the list as filtered when one was opened,
  // so rating someone out of "To rate" doesn't lose your place.
  const [navIds, setNavIds] = useState([]);
  const [advert, setAdvert] = useState(null);
  const [advertError, setAdvertError] = useState('');
  const [closedMessage, setClosedMessage] = useState('');
  const [showAdvert, setShowAdvert] = useState(() => {
    try { return localStorage.getItem(ADVERT_KEY) !== 'no'; } catch { return true; }
  });
  const toggleAdvert = () => setShowAdvert((v) => {
    try { localStorage.setItem(ADVERT_KEY, v ? 'no' : 'yes'); } catch { /* storage unavailable */ }
    return !v;
  });
  const wantAdvert = tab === 'advert' || (openId && showAdvert);
  useEffect(() => {
    if (!wantAdvert || advert || advertError || !ctx) return;
    client.get(`/api/shortlist-panel/${token}/advert`)
      .then((res) => setAdvert(res.data))
      .catch((err) => setAdvertError(err.response?.data?.error || 'Could not load the advert'));
  }, [wantAdvert, advert, advertError, ctx, token]);

  const load = useCallback(() => client.get(`/api/shortlist-panel/${token}`)
    .then((res) => { setCtx(res.data); setSignIn(null); setError(''); })
    .catch((err) => {
      setCtx(null);
      if (err.response?.data?.code === 'VERIFICATION_REQUIRED') { setSignIn(err.response.data); setError(''); return; }
      setError(err.response?.data?.error || 'This link is not valid.');
    }), [token]);
  useEffect(() => { load(); }, [load]);
  // Members have no live connection: while rating or the joint review is
  // under way the page re-reads every minute, so what others do (a vote
  // changed, the discussion ended, a ruling) shows up without a reload.
  const live = ctx && ['Rating', 'Moderation'].includes(ctx.stage);
  useEffect(() => {
    if (!live) return undefined;
    const t = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 60000);
    return () => clearInterval(t);
  }, [live, load]);
  const reviewChanged = useCallback(async (text) => { if (text) setMessage(text); await load(); }, [load]);
  // Any call finding the sign-in over brings the code screen back.
  useEffect(() => {
    const back = (e) => { setCtx(null); setOpenId(null); setSignIn(e.detail); };
    window.addEventListener(COMMITTEE_SIGN_IN_EVENT, back);
    return () => window.removeEventListener(COMMITTEE_SIGN_IN_EVENT, back);
  }, []);
  const signOut = async () => {
    try { await client.delete(`/api/shortlist-panel/${token}/session`); } catch { /* signed out below either way */ }
    setCtx(null); setOpenId(null); setSignIn(null);
    await load();
  };

  const openApplicant = useCallback((id, ids) => {
    setOpenId(id); setApplicant(null);
    if (ids) setNavIds(ids);
    if (!id) return;
    client.get(`/api/shortlist-panel/${token}/applicants/${id}`)
      .then((res) => setApplicant(res.data))
      .catch((err) => setError(err.response?.data?.error || 'Could not load this applicant'));
  }, [token]);

  const list = useMemo(() => ctx?.applicants || [], [ctx]);
  const shown = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return list.filter(FILTERS[filter])
      .filter((a) => words.every((w) => a.candidateName.toLowerCase().includes(w)));
  }, [list, filter, query]);
  const pager = usePagination(shown, { resetKey: `${filter}|${query}` });

  const wide = Boolean(openId && showAdvert && !['disputes', 'advert', 'scores'].includes(tab));
  const wrap = (children) => <div style={{ maxWidth: wide ? 1440 : 1000, margin: '0 auto' }}>{children}</div>;
  if (closedMessage && !ctx?.signingOnly) return wrap(<><PageHeader title="Shortlisting" /><Alert type="success" message={closedMessage} /></>);
  if (signIn?.method === 'microsoft') return <MicrosoftSignIn apiBase={`/api/shortlist-panel/${token}`} info={signIn} onSignedIn={load} />;
  if (signIn) return <CodeSignIn apiBase={`/api/shortlist-panel/${token}`} info={signIn} onSignedIn={load} />;
  if (error && !ctx) return wrap(<><PageHeader title="Shortlisting" /><Alert type="error" message={error} /></>);
  if (!ctx) return wrap(<><Skeleton width={260} height={22} style={{ marginBottom: 12 }} /><Skeleton width="100%" height={200} radius={6} /></>);
  if (ctx.signingOnly) return wrap(<>{closedMessage && <Alert type="success" message={closedMessage} />}<ReportSigning apiBase={`/api/shortlist-panel/${token}`} title="Shortlisting" ctx={ctx} onSigned={setCtx} onSignOut={signOut} /></>);

  const index = navIds.indexOf(openId);
  const done = list.filter((a) => a.complete).length;
  const count = (key) => list.filter(FILTERS[key]).length;
  const filterOptions = [
    { key: 'all', label: 'All', count: list.length },
    { key: 'todo', label: 'To rate', count: count('todo') },
    { key: 'done', label: 'Rated', count: count('done') },
    ...(count('conflict') ? [{ key: 'conflict', label: 'Stood down', count: count('conflict') }] : []),
    ...(count('calibration') ? [{ key: 'calibration', label: 'Calibration', count: count('calibration') }] : [])
  ];
  const readOnly = ctx.stage !== 'Rating' || Boolean(ctx.submittedAt);
  const roleText = ctx.isChair ? ', you chair this committee' : ctx.isSecretary ? ', you are the committee secretary' : '';
  if (ctx.stage === 'Setup') {
    return wrap(
      <>
        <PageHeader title={`Shortlisting - ${ctx.vacancy.jobRef} ${ctx.vacancy.title}`} subtitle={`Hi ${ctx.name}${roleText}. Rating hasn't opened yet.`}
          actions={<Button variant="ghost" onClick={signOut}><LogOut size={14} /> Sign out</Button>} />
        <CommitteeSetup token={token} ctx={ctx} onUpdated={(next) => (next ? setCtx(next) : load())} />
        <OwnHandover apiBase={`/api/shortlist-panel/${token}`} />
      </>
    );
  }

  const submit = async () => {
    if (!(await confirm('Submit your ratings? You won\'t be able to change them afterwards.', { title: 'Submit ratings', confirmLabel: 'Submit' }))) return;
    setSubmitting(true); setError('');
    try {
      // The page then says they have submitted (ctx.submittedAt) - once.
      await client.post(`/api/shortlist-panel/${token}/submit`);
      await load();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not submit');
    } finally {
      setSubmitting(false);
    }
  };

  return wrap(
    <>
      <PageHeader
        title={`Shortlisting - ${ctx.vacancy.jobRef} ${ctx.vacancy.title}`}
        actions={<Button variant="ghost" onClick={signOut}><LogOut size={14} /> Sign out</Button>}
        subtitle={`Hi ${ctx.name}${roleText}. ${ctx.stage === 'Moderation' ? 'Rating has closed - the committee is reviewing what it disagreed on.' : ctx.rates === false ? 'The secretary doesn\'t rate: follow the committee\'s progress here.' : "Rate each applicant against the job's requirements - the other members can't see your ratings until rating closes."}`}
      />
      <Alert type="error" message={error} />
      <Alert type="success" message={message} />
      {((ctx.ratingDeadline && ctx.stage === 'Rating') || ctx.moderationDeadline) && ctx.stage !== 'Closed' && (
        <Alert type="info" message={[
          ctx.ratingDeadline && ctx.stage === 'Rating' && `Your own ratings are due by ${showDateTime(ctx.ratingDeadline)}.`,
          ctx.moderationDeadline && `The committee's joint review (settling what members disagreed on) ends by ${showDateTime(ctx.moderationDeadline)}.`
        ].filter(Boolean).join(' ')} />
      )}
      {ctx.submittedAt && <Alert type="success" message="You have submitted your ratings. Thank you." />}
      {ctx.progress && <div id="committee-steps"><CommitteeSteps token={token} ctx={ctx} onChanged={load} onClosed={(text) => { setClosedMessage(text); load(); }} /></div>}
      <NeedsYou pending={ctx.pending} onOpen={(t) => { if (t) { setTab(t); setOpenId(null); } else document.getElementById('committee-steps')?.scrollIntoView({ behavior: 'smooth' }); }} />

      <div role="tablist" style={{ display: 'flex', gap: 4, borderBottom: '1px solid var(--color-border)', marginBottom: 12, flexWrap: 'wrap' }}>
        {[
          ...(ctx.rates === false ? [] : [['applicants', 'My ratings']]),
          ['advert', 'The advert'],
          ...(ctx.disputes && ctx.stage === 'Moderation' ? [['disputes', 'Disputed items']] : []),
          ...(ctx.stage === 'Moderation' && ctx.scoring !== 1 ? [['scores', 'Committee scores']] : [])
        ].map(([k, label]) => {
          // A tab with something waiting for this member is marked: an amber
          // count; otherwise a plain count where it helps (items still split).
          const waiting = (ctx.pending || []).filter((p) => p.tab === k).length > 0;
          const n = k === 'applicants' ? (readOnly ? 0 : list.filter((a) => !a.complete && !a.conflict).length)
            : k === 'disputes' ? (ctx.review?.stillSplit ?? (ctx.disputes || []).reduce((x, d) => x + d.items.filter((i) => !i.decision && !i.agreed).length, 0))
              : 0;
          return (
            <button key={k} role="tab" aria-selected={tab === k} type="button" onClick={() => setTab(k)}
              aria-label={waiting ? `${label} - needs you` : undefined}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 6,
                background: waiting && tab !== k ? 'var(--color-bg-subtle)' : 'none', border: 'none', padding: '8px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 14, fontWeight: 600,
                borderRadius: 'var(--radius-sm) var(--radius-sm) 0 0',
                borderBottom: `2px solid ${tab === k ? 'var(--color-primary)' : waiting ? 'var(--color-warning)' : 'transparent'}`,
                color: tab === k ? 'var(--color-primary-dark)' : waiting ? 'var(--color-text)' : 'var(--color-text-muted)'
              }}>
              {k === 'disputes' && <Crown size={13} />}{k === 'advert' && <FileText size={13} />} {label}
              {n > 0 && (
                <span style={{
                  minWidth: 20, padding: '0 6px', borderRadius: 999, fontSize: 12, lineHeight: '20px', textAlign: 'center',
                  background: waiting ? 'var(--color-warning)' : 'var(--color-bg-subtle)', color: waiting ? '#fff' : 'var(--color-text-muted)'
                }}>{n}</span>
              )}
              {waiting && n === 0 && <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 999, background: 'var(--color-warning)' }} />}
            </button>
          );
        })}
      </div>

      {tab === 'advert' ? (
        <AdvertPane advert={advert} error={advertError} />
      ) : tab === 'scores' && ctx.stage === 'Moderation' ? (
        <CommitteeScores token={token} scoring={ctx.scoring} />
      ) : tab === 'disputes' && ctx.disputes && ctx.stage === 'Moderation' ? (
        <Disputes token={token} disputes={ctx.disputes || []} review={ctx.review} onChanged={reviewChanged} />
      ) : ctx.rates === false ? (
        <p style={muted}>Open the advert, or - at the joint review - the disputed items and the committee&apos;s scores, from the tabs above.</p>
      ) : openId ? (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
            <Button variant="ghost" onClick={() => openApplicant(null)}><ChevronLeft size={14} /> All applicants</Button>
            <span style={muted}>Applicant {index + 1} of {navIds.length}{navIds.length < list.length ? ` (filtered from ${list.length})` : ''}</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <Button variant="ghost" aria-pressed={showAdvert} onClick={toggleAdvert}><FileText size={14} /> {showAdvert ? 'Hide the advert' : 'Show the advert alongside'}</Button>
              <Button variant="ghost" aria-label="Previous applicant" disabled={index <= 0} onClick={() => openApplicant(navIds[index - 1])}><ChevronLeft size={14} /></Button>
              <Button variant="ghost" aria-label="Next applicant" disabled={index < 0 || index >= navIds.length - 1} onClick={() => openApplicant(navIds[index + 1])}><ChevronRight size={14} /></Button>
            </div>
          </div>
          {!applicant ? <Skeleton width="100%" height={240} radius={6} /> : (
            <div className={`grid grid-cols-1 md:grid-cols-2 ${showAdvert ? 'xl:grid-cols-3' : ''} gap-4`} style={{ alignItems: 'start' }}>
              {showAdvert && <AdvertPane advert={advert} error={advertError} />}
              <Profile applicant={applicant} />
              <RatingSheet token={token} applicant={applicant} points={ctx.points} onSaved={load}
                onNext={() => (index >= 0 && index < navIds.length - 1 ? openApplicant(navIds[index + 1]) : openApplicant(null))} />
            </div>
          )}
        </>
      ) : (
        <>
          <p style={muted}>
            {done} of {list.length} rated.{' '}
            {list.some((a) => a.calibration) && 'Applicants marked "calibration" are rated by every member, so the committee can compare standards.'}
          </p>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
            <Chips options={filterOptions} value={filter} onChange={setFilter} />
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, flex: '1 1 220px', maxWidth: 320, padding: '6px 10px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', background: 'var(--color-bg)' }}>
              <Search size={14} color="var(--color-text-muted)" />
              <input type="search" aria-label="Search applicants by name" placeholder="Search by name" value={query} onChange={(e) => setQuery(e.target.value)}
                style={{ border: 'none', outline: 'none', flex: 1, minWidth: 0, fontFamily: 'inherit', fontSize: 13, background: 'transparent', color: 'var(--color-text)' }} />
            </label>
          </div>
          <Card style={{ padding: 0, overflow: 'hidden' }}>
            {shown.length === 0 && <p style={{ ...muted, margin: 0, padding: 12 }}>No applicants match.</p>}
            {pager.pageRows.map((a, i) => (
              <button key={a.applicationId} type="button" onClick={() => openApplicant(a.applicationId, shown.map((x) => x.applicationId))} className="list-row" style={{
                display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', textAlign: 'left', gap: 8,
                background: 'var(--color-bg)', border: 'none', borderTop: i ? '1px solid var(--color-border)' : 'none',
                padding: '10px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 14, color: 'var(--color-text)'
              }}>
                <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  {a.complete ? <CheckCircle2 size={16} color="var(--color-accent)" /> : <Circle size={16} color="var(--color-border)" />}
                  {a.candidateName}
                  {a.calibration && <span style={muted}>· calibration</span>}
                </span>
                <span style={muted}>{a.conflict ? 'Stood down' : `${a.rated}/${ctx.criteria.length} rated`}</span>
              </button>
            ))}
            <Pagination {...pager.props} noun="applicants" />
          </Card>
          {!readOnly && (
            <div style={{ marginTop: 16, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
              <Button onClick={submit} disabled={done < list.length} loading={submitting}>Submit my ratings</Button>
              <span style={muted}>{done < list.length ? `Rate every applicant to submit (${list.length - done} left).` : 'Everything is rated. Submitting locks your ratings.'}</span>
            </div>
          )}
        </>
      )}
      <OwnHandover apiBase={`/api/shortlist-panel/${token}`} />
    </>
  );
}
