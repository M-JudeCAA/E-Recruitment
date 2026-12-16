import React, { useCallback, useEffect, useState } from 'react';
import { Users, Crown, Trash2, Plus, Send, Link2, ChevronDown, ChevronUp, Gavel, Lock, ListChecks, ShieldCheck, Undo2, PenLine } from 'lucide-react';
import { Link } from 'react-router-dom';
import staffClient from '../models/staffApiClient';
import Card from './Card';
import Button from './Button';
import Alert from './Alert';
import StatusBadge from './StatusBadge';
import Pagination, { usePagination } from './Pagination';
import LoadingState from './LoadingState';
import { useConfirm } from './ConfirmDialog';
import { useReportError } from './ErrorDialog';
import DirectoryPersonField from './DirectoryPersonField';
import { searchDirectory } from '../models/directorySearch';
import ReasonDialog from './ReasonDialog';
import InfoTip from './InfoTip';
import SheetLock from './SheetLock';
import SheetSection from './SheetSection';
import SeatHandovers from './SeatHandovers';
import { ReportButton } from './ReportViewer';
import { inputStyle, sectionLabel, hintText, chipStyle } from './interviews/formStyles';
import { BAND_LABELS, CONSENSUS_LABELS, QUALIFIED_BANDS, STAGE_LABELS, PASS_MARK, ratingLabel, sheetPoints, formatPoints } from '../utils/shortlistCommittee';
import { showDateTime } from '../utils/dates';

// HR's side of a vacancy's shortlisting committee (backend
// shortlistCommitteeController.js). Setup: the committee first - anyone at
// UCAA, one chair - nominated by HR and approved by the DHRA (a Director),
// who may change the members first; then the assessment sheet (generated
// from the vacancy's requirements), which the committee's secretary prepares
// on their link - folded away here (SheetSection) for HR to step in. Rating: members rate through their private links, blind
// to each other; HR sees progress only. Moderation: the ranking appears and
// the chair settles disputed items. Closed: the committee's result is the
// proposed interview shortlist - everyone it passed, in its order, no number
// chosen and no reordering. A Principal HR Officer or Manager reviews it and
// sends it to the DHRA, who presents the report to EXCO; EXCO's decision is
// the only approval (15 Dec 2026).

const ROLE_RANK = { HR_Officer: 1, Senior_HR_Officer: 2, Principal_HR_Officer: 3, Manager: 4, Director: 5 };

const errorOf = (err, fallback) => err.response?.data?.error || fallback;

function toLocalInput(value) {
  if (!value) return '';
  const d = new Date(value);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// What the pass mark means for the essential criteria, in words (UAT, 14 Dec
// 2026: "An applicant must have" - the old line, listing what an applicant
// "can miss", read as if the requirements were optional). Which criterion is
// which is shown on its own row ("Must be met" / "Can be offset"), so the
// line names none of them.
function MakeUpLine({ rows, sheet }) {
  if (!rows.some((c) => c.kind === 'Essential')) return null;
  const desirable = rows.some((c) => c.kind === 'Desirable');
  let text;
  if (!desirable) {
    text = `An applicant must have every essential criterion: there are no desirable criteria, so meeting them all (70 points) is the only way to reach the pass mark of ${PASS_MARK}.`;
  } else if (!sheet.canMiss.length) {
    text = `An applicant must have every essential criterion: each is worth more than the 30 desirable points, so an applicant without any one of them falls below the pass mark of ${PASS_MARK}.`;
  } else {
    text = `An applicant must have the essential criteria: meeting all of them gives 70 points, the pass mark. `
      + (sheet.mustMeet.length ? 'One marked "Must be met" is worth more than the 30 desirable points, so an applicant without it fails. ' : '')
      + `One marked "Can be offset" is worth 30 points or less, so an applicant rated Not met on it passes only if their desirable ratings make up its points.`;
  }
  return (
    <p style={{ ...hintText, margin: '8px 0 0', padding: '8px 10px', background: 'var(--color-bg-subtle)', borderRadius: 'var(--radius-sm)' }}>{text}</p>
  );
}

// The weights, strongest first: 5 is the default for a new criterion.
const WEIGHT_OPTIONS = [[5, '5 - Heavy'], [4, '4'], [3, '3 - Medium'], [2, '2'], [1, '1 - Light']];
const DEFAULT_WEIGHT = 5;
const LABEL_MAX = 600;

const columnHead = { ...hintText, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 2 };

// readOnly: the sheet as it stands, for a locked sheet or someone who
// doesn't edit it (the chair's link while there is a secretary).
export function CriteriaEditor({ criteria, onSave, saving, readOnly = false }) {
  const [rows, setRows] = useState(criteria);
  useEffect(() => setRows(criteria), [criteria]);
  const set = (i, patch) => setRows(rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  const dirty = JSON.stringify(rows) !== JSON.stringify(criteria);
  const sheet = sheetPoints(rows);
  const hasDesirable = rows.some((c) => c.kind === 'Desirable');
  const tooLong = rows.some((c) => (c.label || '').trim().length > LABEL_MAX);

  return (
    <div style={{ marginBottom: 16 }}>
      <span style={sectionLabel}>Assessment sheet</span>
      <p style={{ ...hintText, marginTop: 0 }}>
        Built from the vacancy's requirements. Essential criteria are rated Met / Not met and share 70 points; desirable criteria are
        rated 0 (not held) to 5 and share 30. An applicant passes with {PASS_MARK} points or more. The secretary prepares the sheet and locks it
        before rating opens (HR can too).
      </p>
      {rows.length > 0 && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4, flexWrap: 'wrap' }}>
          <span style={{ ...columnHead, width: 120 }}>Kind</span>
          <span style={{ ...columnHead, flex: '1 1 260px' }}>Criterion</span>
          <span style={{ ...columnHead, width: 130, flex: '0 0 130px' }}>
            Weight
            <InfoTip label="About weights">
              <p>The weight says how much a criterion counts within its group: 5 - Heavy counts five times as much as 1 - Light.</p>
              <p>Essential criteria share 70 points and desirable ones 30, divided in proportion to their weights. Two essential criteria at
                5 and one at 1 are worth 31.8, 31.8 and 6.4 points; give them all the same weight and they share the 70 equally.</p>
              <p>The points each criterion is worth are shown beside it as you change the weights.</p>
            </InfoTip>
          </span>
          <span style={{ ...columnHead, width: 70, justifyContent: 'flex-end' }}>
            Points
            <InfoTip label="About points" align="right">
              <p>What the criterion adds to an applicant's score (out of 100). An essential criterion earns its points only when the
                committee agrees it is Met; a desirable one earns its points x the average rating / 5.</p>
            </InfoTip>
          </span>
        </div>
      )}
      {rows.map((c, i) => {
        const key = c.id || `#${i}`;
        const length = (c.label || '').length;
        if (readOnly) {
          return (
            <div key={key} style={{ display: 'flex', gap: 6, alignItems: 'flex-start', marginBottom: 6, fontSize: 14 }}>
              <span style={{ width: 120, flexShrink: 0 }}>{c.kind}</span>
              <span style={{ flex: '1 1 260px', whiteSpace: 'pre-wrap' }}>{c.label}</span>
              <span style={{ width: 130, flex: '0 0 130px' }}>{(WEIGHT_OPTIONS.find(([w]) => w === c.weight) || [null, c.weight])[1]}</span>
              <span style={{ ...hintText, width: 70, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{formatPoints(sheet.points[key])} pts</span>
            </div>
          );
        }
        return (
          <div key={key} style={{ marginBottom: 6 }}>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <select aria-label="Kind" value={c.kind} onChange={(e) => set(i, { kind: e.target.value })} style={{ ...inputStyle, width: 120 }}>
                <option value="Essential">Essential</option>
                <option value="Desirable">Desirable</option>
              </select>
              <input aria-label="Criterion" value={c.label} maxLength={LABEL_MAX} onChange={(e) => set(i, { label: e.target.value })} style={{ ...inputStyle, flex: '1 1 260px' }} />
              <select aria-label="Weight" value={c.weight} onChange={(e) => set(i, { weight: Number(e.target.value) })} style={{ ...inputStyle, width: 130, flex: '0 0 130px' }}>
                {WEIGHT_OPTIONS.map(([w, text]) => <option key={w} value={w}>{text}</option>)}
              </select>
              <span style={{ ...hintText, width: 70, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                {formatPoints(sheet.points[key])} pts
              </span>
              {c.kind === 'Essential' && hasDesirable && sheet.mustMeet.includes(key) && (
                <span style={{ ...hintText, color: 'var(--color-danger)', fontWeight: 600 }} title="Worth more than the 30 desirable points, so an applicant without it fails">Must be met</span>
              )}
              {c.kind === 'Essential' && hasDesirable && sheet.canMiss.includes(key) && (
                <span style={hintText} title="Worth 30 points or less: desirable points can make it up">Can be offset</span>
              )}
              {c.autoKey && <span style={hintText} title="Raters see the automated check for this criterion">system check</span>}
              <button type="button" aria-label="Remove criterion" onClick={() => setRows(rows.filter((_, idx) => idx !== i))}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-danger)' }}><Trash2 size={14} /></button>
            </div>
            {length > LABEL_MAX - 100 && (
              <span style={{ ...hintText, display: 'block', marginTop: 2, color: length >= LABEL_MAX ? 'var(--color-danger)' : undefined }}>
                {length} of {LABEL_MAX} characters
              </span>
            )}
          </div>
        );
      })}
      <MakeUpLine rows={rows} sheet={sheet} />
      {!readOnly && (
      <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
        <Button variant="ghost" onClick={() => setRows([...rows, { kind: 'Essential', label: '', weight: DEFAULT_WEIGHT }])}><Plus size={14} /> Add criterion</Button>
        <Button onClick={() => onSave(rows)} disabled={!dirty || tooLong} loading={saving} loadingText="Saving...">Save sheet</Button>
      </div>
      )}
    </div>
  );
}

// Adding a member (UAT, 3 Dec 2026): the name field suggests UCAA staff
// from the Microsoft directory as HR types, and picking one fills in their
// name and UCAA email. Anyone else is typed in - name and email - and an
// address outside UCAA's domains needs the reason (a rare special case).
// Also the interview panel's (InterviewPanel.jsx): noun names who is added,
// withTitle asks for their job title (from the directory when picked) - the
// interview report lists it.
export function AddMemberForm({ onAdd, busy, internalDomains = [], noun = 'member', withTitle = false }) {
  const blank = { name: '', email: '', isChair: false, externalReason: '', picked: false, ...(withTitle ? { title: '' } : {}) };
  const [form, setForm] = useState(blank);
  const [directoryDown, setDirectoryDown] = useState(false);
  const domain = form.email.includes('@') ? form.email.split('@').pop().trim().toLowerCase() : '';
  const external = Boolean(domain) && internalDomains.length > 0 && !internalDomains.includes(domain);
  const submit = (e) => {
    e.preventDefault();
    const { picked, ...body } = form;
    onAdd({ ...body, externalReason: external ? body.externalReason : undefined }).then((ok) => ok && setForm(blank));
  };
  return (
    <form onSubmit={submit} style={{ marginTop: 12, padding: '12px 12px 4px', border: '1px dashed var(--color-border)', borderRadius: 'var(--radius-sm)' }}>
      <span style={sectionLabel}>Add a {noun}</span>
      <DirectoryPersonField label="Name" required value={form.name} picked={form.picked}
        search={searchDirectory} unavailable={directoryDown} onUnavailable={() => setDirectoryDown(true)}
        hint={directoryDown
          ? 'The UCAA directory can\'t be searched here - type the name and email.'
          : 'Start typing to pick someone from UCAA - their email fills in. For someone from outside UCAA, type their name and email.'}
        onType={(name) => setForm((f) => ({ ...f, name, ...(f.picked ? { email: '', picked: false } : {}) }))}
        onPick={(person) => setForm((f) => ({ ...f, name: person.name, email: person.email, picked: true, externalReason: '', ...(withTitle ? { title: person.jobTitle || f.title || '' } : {}) }))} />
      <label style={{ display: 'block', marginBottom: 12, maxWidth: 640 }}>
        <span style={{ display: 'block', fontSize: 14, color: 'var(--color-text-muted)', marginBottom: 6 }}>Email<span style={{ color: 'var(--color-primary)', marginLeft: 4 }}>*</span></span>
        <input aria-label="Email" type="email" value={form.email} disabled={form.picked} required
          onChange={(e) => setForm({ ...form, email: e.target.value })} style={{ ...inputStyle, width: '100%', boxSizing: 'border-box' }} />
        <span style={{ display: 'block', ...hintText, marginTop: 4 }}>
          {form.picked ? 'From the UCAA directory - type a different name to change it. They sign in with their Microsoft account.'
            : external ? 'This address is outside UCAA - say why someone from outside is needed. They sign in with a code emailed to them.' : ''}
        </span>
      </label>
      {withTitle && (
        <label style={{ display: 'block', marginBottom: 12, maxWidth: 640 }}>
          <span style={{ display: 'block', fontSize: 14, color: 'var(--color-text-muted)', marginBottom: 6 }}>Job title</span>
          <input aria-label="Job title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} style={{ ...inputStyle, width: '100%', boxSizing: 'border-box' }} />
        </label>
      )}
      {external && (
        <input aria-label="Why someone from outside UCAA is needed" placeholder="Why someone from outside UCAA is needed (special case)"
          value={form.externalReason} onChange={(e) => setForm({ ...form, externalReason: e.target.value })}
          style={{ ...inputStyle, width: '100%', maxWidth: 640, boxSizing: 'border-box', marginBottom: 12 }} />
      )}
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
        <label style={{ ...hintText, display: 'flex', gap: 4, alignItems: 'center' }}>
          <input type="checkbox" checked={form.isChair} onChange={(e) => setForm({ ...form, isChair: e.target.checked })} /> Chair
        </label>
        <Button type="submit" variant="secondary" disabled={busy || !form.name.trim() || !form.email.trim()}><Plus size={14} /> Add {noun}</Button>
      </div>
    </form>
  );
}

function MembersEditor({ members, editable, onAdd, onRemove, onMakeChair, onSetSecretary, onReissue, busy, internalDomains }) {
  return (
    <div style={{ marginBottom: 16 }}>
      <span style={sectionLabel}>Committee</span>
      <p style={{ ...hintText, marginTop: 0 }}>
        Anyone at UCAA, HR included - but not an applicant for this vacancy. Someone from outside UCAA only as a special case,
        with the reason. At least three members rate. One member chairs: the chair opens rating, starts the joint review, rules on
        the items the committee disagreed on and closes the exercise. One member can be the secretary, who doesn't rate: they prepare and lock
        the assessment sheet and can close the exercise. Once the DHRA approves the committee, the chair and secretary get their links. The
        secretary can only be changed before rating opens.
      </p>
      {members.map((m) => (
        <div key={m.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 0', borderTop: '1px solid var(--color-border)', flexWrap: 'wrap' }}>
          <span style={{ flex: '1 1 200px', minWidth: 0 }}>
            <strong>{m.name}</strong> {m.isChair && <span style={{ ...hintText, color: 'var(--color-gold-dark)' }}><Crown size={12} /> chair</span>}
            {m.isSecretary && <span style={{ ...hintText, color: 'var(--color-primary)' }}><PenLine size={12} /> secretary</span>}
            <span style={{ display: 'block', ...hintText }}>{m.email}</span>
            {m.externalReason && <span style={{ display: 'block', ...hintText }}><strong>From outside UCAA:</strong> {m.externalReason}</span>}
            {m.tookOverFrom && <span style={{ display: 'block', ...hintText }}>Took over from {m.tookOverFrom}</span>}
          </span>
          {m.assigned != null && m.assigned > 0 && (
            <span style={hintText}>
              {m.completed}/{m.assigned} rated{m.conflicts ? ` · ${m.conflicts} conflict${m.conflicts === 1 ? '' : 's'}` : ''}
              {' · '}{m.submittedAt ? <strong style={{ color: 'var(--color-accent)' }}>submitted</strong> : 'not submitted'}
            </span>
          )}
          {!m.isChair && onMakeChair && <button type="button" style={chipStyle(false)} onClick={() => onMakeChair(m)} disabled={busy}><Crown size={12} /> Make chair</button>}
          {!m.isChair && onSetSecretary && (
            <button type="button" style={chipStyle(false)} onClick={() => onSetSecretary(m, !m.isSecretary)} disabled={busy}>
              <PenLine size={12} /> {m.isSecretary ? 'Not secretary' : 'Make secretary'}
            </button>
          )}
          {onReissue && <button type="button" style={chipStyle(false)} onClick={() => onReissue(m)} disabled={busy}><Link2 size={12} /> New link</button>}
          {editable && <button type="button" style={{ ...chipStyle(false), color: 'var(--color-danger)' }} onClick={() => onRemove(m)} disabled={busy}><Trash2 size={12} /> Remove</button>}
        </div>
      ))}
      {editable && <AddMemberForm onAdd={onAdd} busy={busy} internalDomains={internalDomains} />}
    </div>
  );
}

// Rating: applicants left with fewer than two raters who can still rate
// them (members stood down) - HR adds another member to each.
function CoverageList({ coverage, onAdd, busy }) {
  const [picked, setPicked] = useState({});
  if (!coverage?.length) return null;
  return (
    <div style={{ background: 'var(--color-warning-light)', borderRadius: 'var(--radius-sm)', padding: '8px 12px', marginBottom: 12 }}>
      <span style={sectionLabel}>Applicants who need another rater</span>
      <p style={{ ...hintText, marginTop: 0 }}>Members stood down from these applicants, leaving fewer than two to rate them. Add another member - they are emailed.</p>
      {coverage.map((c) => (
        <div key={c.applicationId} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '4px 0' }}>
          <strong style={{ fontSize: 14, flex: '1 1 180px' }}>{c.candidateName}</strong>
          <span style={{ ...hintText, flex: '1 1 220px' }}>{c.raters.map((r) => `${r.name}${r.conflict ? ' (stood down)' : ''}`).join(', ')}</span>
          {c.available.length ? (
            <>
              <select aria-label={`Add a rater for ${c.candidateName}`} value={picked[c.applicationId] || ''} style={{ ...inputStyle, width: 180 }}
                onChange={(e) => setPicked({ ...picked, [c.applicationId]: e.target.value })}>
                <option value="">Choose a member</option>
                {c.available.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
              <button type="button" style={chipStyle(true)} disabled={busy || !picked[c.applicationId]}
                onClick={() => onAdd(c, Number(picked[c.applicationId]))}><Plus size={12} /> Add rater</button>
            </>
          ) : <span style={hintText}>Every other member has submitted - the chair will rule on this applicant at moderation.</span>}
        </div>
      ))}
    </div>
  );
}

function ResultsTable({ exercise, canEdit, onActingChair, busy }) {
  const [open, setOpen] = useState(null);
  const { points } = sheetPoints(exercise.criteria);
  const pager = usePagination(exercise.results);
  const criteria = exercise.criteria;
  // Scoring 2: essential and desirable points, total, pass/fail; scoring 1
  // (closed before 3 Dec 2026): band, score and agreement as they were.
  const v2 = exercise.scoring !== 1;
  const headers = v2
    ? ['Rank', 'Applicant', 'Result', 'Essential /70', 'Desirable /30', 'Score', 'Raters', '']
    : ['Rank', 'Applicant', 'Committee view', 'Score', 'Agreement', 'Raters', ''];
  const num = { padding: '8px 10px', fontVariantNumeric: 'tabular-nums' };
  return (
    <div style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', marginBottom: 12, overflowX: 'auto' }}>
      {v2 && <p style={{ ...hintText, margin: 0, padding: '8px 10px' }}>Pass mark {PASS_MARK}.{exercise.status === 'Closed' ? '' : ' While an essential criterion is disputed it earns nothing, so a disputed applicant\'s score is what is settled so far.'}</p>}
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
        <thead>
          <tr style={{ background: 'var(--color-bg-subtle)', textAlign: 'left' }}>
            {headers.map((h) => <th key={h} style={{ padding: '8px 10px', fontWeight: 600 }}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {pager.pageRows.map((r) => (
            <React.Fragment key={r.applicationId}>
              <tr style={{ borderTop: '1px solid var(--color-border)' }}>
                <td style={{ padding: '8px 10px', fontVariantNumeric: 'tabular-nums' }}>{QUALIFIED_BANDS.includes(r.band) ? r.rank : '—'}</td>
                <td style={{ padding: '8px 10px' }}>{r.candidateName}</td>
                <td style={{ padding: '8px 10px' }}>
                  <StatusBadge status={r.band} label={BAND_LABELS[r.band]} />
                  {r.disputed.length > 0 && <span style={{ ...hintText, marginLeft: 6 }}>{r.disputed.length} to settle</span>}
                  {v2 && r.consensus && <span style={{ ...hintText, marginLeft: 6 }}>{CONSENSUS_LABELS[r.consensus]}</span>}
                  {r.chairConflicted && r.band === 'Disputed' && exercise.status === 'Moderation' && (
                    <div style={{ ...hintText, marginTop: 4 }}>
                      Chair stood down.{' '}
                      {canEdit ? (
                        <select aria-label={`Acting chair for ${r.candidateName}`} value={r.actingChair?.memberId || ''} disabled={busy}
                          onChange={(e) => onActingChair(r, e.target.value ? Number(e.target.value) : null)} style={{ ...inputStyle, padding: '2px 6px', fontSize: 12 }}>
                          <option value="">Name an acting chair...</option>
                          {exercise.members.filter((m) => !m.isChair && !r.raters.some((x) => x.memberId === m.id && x.conflict))
                            .map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                        </select>
                      ) : (r.actingChair ? `Acting chair: ${r.actingChair.name}` : 'No acting chair yet')}
                    </div>
                  )}
                </td>
                {v2 ? (
                  <>
                    <td style={num}>{formatPoints(r.essentialPoints)}</td>
                    <td style={num}>{formatPoints(r.desirablePoints)}</td>
                    <td style={{ ...num, fontWeight: 600 }}>{formatPoints(r.score)}</td>
                  </>
                ) : (
                  <>
                    <td style={num}>{r.score}</td>
                    <td style={num}>{Math.round(r.agreement * 100)}%</td>
                  </>
                )}
                <td style={{ padding: '8px 10px' }}>{r.raterCount}</td>
                <td style={{ padding: '8px 10px' }}>
                  <button type="button" aria-label={open === r.applicationId ? 'Hide ratings' : 'Show ratings'} onClick={() => setOpen(open === r.applicationId ? null : r.applicationId)}
                    style={{ background: 'none', border: 'none', cursor: 'pointer' }}>{open === r.applicationId ? <ChevronUp size={16} /> : <ChevronDown size={16} />}</button>
                </td>
              </tr>
              {open === r.applicationId && (
                <tr>
                  <td colSpan={headers.length} style={{ padding: '4px 10px 12px', background: 'var(--color-bg-subtle)' }}>
                    {criteria.map((c) => {
                      const result = r.criteria.find((x) => x.id === c.id);
                      return (
                        <div key={c.id} style={{ fontSize: 13, padding: '4px 0' }}>
                          <strong>{c.label}</strong> <span style={hintText}>({c.kind})</span>
                          {c.kind === 'Essential' && <> · {result.outcome === 'Disputed' ? <strong style={{ color: 'var(--color-warning)' }}>Disputed</strong> : result.outcome === 'Met' ? 'Met' : 'Not met'}{result.decidedByChair ? ' (chair\'s ruling)' : result.unanimous ? ' (unanimous)' : ''}</>}
                          {c.kind === 'Desirable' && result.average != null && <> · average {result.average}/5</>}
                          {(exercise.ratingChanges || []).filter((h) => h.applicationId === r.applicationId && h.criterionId === c.id).map((h) => (
                            <div key={`${h.name}-${h.at}`} style={{ ...hintText, color: 'var(--color-primary)' }}>
                              {h.name} changed their vote at the review: {ratingLabel(c, h.from)} to {ratingLabel(c, h.to)} - "{h.reason}" ({showDateTime(h.at)})
                            </div>
                          ))}
                          {v2 && points[c.id] != null && <span style={hintText}> · {formatPoints(Math.round(points[c.id] * (result.credit || 0) * 10) / 10)} of {formatPoints(points[c.id])} pts</span>}
                          <div style={hintText}>
                            {r.raters.filter((x) => x.submitted).map((x) => (x.conflict
                              ? `${x.name}: stood down (${x.conflictReason})`
                              : `${x.name}: ${ratingLabel(c, x.ratings[c.id]?.value, exercise.scoring)}${x.ratings[c.id]?.comment ? ` - "${x.ratings[c.id].comment}"` : ''}`)).join(' · ')}
                          </div>
                        </div>
                      );
                    })}
                  </td>
                </tr>
              )}
            </React.Fragment>
          ))}
        </tbody>
      </table>
      <Pagination {...pager.props} noun="applicants" />
    </div>
  );
}

const NOMINATION_TEXT = {
  Draft: 'Not yet sent to the DHRA.',
  Submitted: 'With the DHRA for approval.',
  Approved: 'Approved by the DHRA.',
  Returned: 'Returned by the DHRA.'
};

// The nomination (FR-ATS-046): HR submits the members; the DHRA approves,
// returns them with a reason, or changes them first.
function NominationPanel({ exercise, canEdit, isDhra, busy, onSubmit, onApprove, onReturn }) {
  const s = exercise.nominationStatus;
  const when = (d) => (d ? showDateTime(d) : '');
  const tone = s === 'Approved' ? 'var(--color-accent)' : s === 'Returned' ? 'var(--color-danger)' : s === 'Submitted' ? 'var(--color-warning)' : 'var(--color-border)';
  return (
    <div style={{ borderStyle: 'solid', borderColor: tone, borderWidth: '1px 1px 1px 4px', borderRadius: 'var(--radius-sm)', padding: '10px 12px', margin: '12px 0' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <ShieldCheck size={16} /> <strong>Committee approval</strong>
        <span style={{ fontSize: 13 }}>{NOMINATION_TEXT[s]}</span>
      </div>
      <div style={{ ...hintText, marginTop: 4 }}>
        {exercise.nominationSubmittedAt && `Submitted ${when(exercise.nominationSubmittedAt)}${exercise.nominationSubmittedBy ? ` by ${exercise.nominationSubmittedBy.name}` : ''}. `}
        {exercise.nominationDecidedAt && `${s === 'Returned' ? 'Returned' : 'Approved'} ${when(exercise.nominationDecidedAt)}${exercise.nominationDecidedBy ? ` by ${exercise.nominationDecidedBy.name}` : ''}.`}
        {s === 'Submitted' && exercise.nominationSubmittedByYou && (isDhra ? ' You submitted it, so another Director approves or returns it - it is in their Inbox.' : ' The DHRA approves or returns it - it is in their Inbox.')}
        {s === 'Submitted' && !exercise.nominationSubmittedByYou && (isDhra ? ' You can change the members below before approving - every change is recorded.' : ' Members can\'t be changed while it is with the DHRA.')}
        {s === 'Approved' && ' Changing the members now sends the committee back for approval.'}
      </div>
      {s === 'Returned' && exercise.nominationReturnReason && (
        <div style={{ fontSize: 13, marginTop: 4 }}><strong>DHRA's reason:</strong> {exercise.nominationReturnReason}</div>
      )}
      <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
        {canEdit && ['Draft', 'Returned'].includes(s) && (
          <Button onClick={onSubmit} loading={busy}><Send size={14} /> Submit to the DHRA for approval</Button>
        )}
        {isDhra && s === 'Submitted' && !exercise.nominationSubmittedByYou && (
          <>
            <Button onClick={onApprove} loading={busy}><ShieldCheck size={14} /> Approve committee</Button>
            <Button variant="ghost" onClick={onReturn} disabled={busy}><Undo2 size={14} /> Return to HR</Button>
          </>
        )}
      </div>
    </div>
  );
}

// Internal applicants whose UCAA employment HR hasn't verified - they applied
// before that was required. The committee may rate them, but a shortlist that
// includes them is refused until they are verified (or rejected).
function UnverifiedApplicants({ people }) {
  if (!people?.length) return null;
  return (
    <Alert type="warning" message={<>
      <strong>{people.length} internal applicant{people.length === 1 ? '' : 's'} not yet verified by HR.</strong>{' '}
      They can't be put on the interview shortlist until their employment is checked:{' '}
      {people.map((p, i) => (
        <React.Fragment key={p.applicationId}>
          {i > 0 && ', '}
          <Link to={`/hr/verification?open=${p.candidateId}`}>{p.name}</Link>{p.status === 'Discrepancy_Flagged' ? ' (discrepancy)' : ''}
        </React.Fragment>
      ))}.
    </>} />
  );
}

export default function ShortlistCommittee({ vacancy, staffRole, onChanged, onManagedChange, reloadKey }) {
  const confirm = useConfirm();
  const reportError = useReportError();
  const canEdit = (ROLE_RANK[staffRole] || 0) >= ROLE_RANK.Senior_HR_Officer;
  const isDhra = (ROLE_RANK[staffRole] || 0) >= ROLE_RANK.Director;
  const [returning, setReturning] = useState(false);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [links, setLinks] = useState([]);

  const base = `/api/shortlist-committee/vacancies/${vacancy.id}`;
  const load = useCallback(() => staffClient.get(base)
    .then((res) => { setData(res.data); onManagedChange?.(Boolean(res.data.exercise)); })
    .catch((err) => setError(errorOf(err, 'Could not load the shortlisting committee'))), [base, onManagedChange]);
  useEffect(() => { load(); }, [load, reloadKey]);

  const run = async (request, success) => {
    setBusy(true); setError(''); setMessage('');
    try {
      const res = await request();
      if (res?.data?.exercise !== undefined) setData(res.data); else await load();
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

  if (!data) return error ? <Alert type="error" message={error} /> : <LoadingState label="Loading the shortlisting committee..." />;
  const { exercise } = data;
  const unverified = <UnverifiedApplicants people={data.unverifiedInternal} />;

  if (!exercise) {
    return (
      <Card accent="var(--color-primary)">
        <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <Users size={22} color="var(--color-primary)" />
          <div style={{ flex: 1, minWidth: 240 }}>
            <strong>Shortlisting committee</strong>
            <p style={{ ...hintText, fontSize: 13 }}>
              A committee of UCAA staff rates every screened applicant ({data.poolCount} now) against the job's requirements. The
              system scores them out of 100 - 70 for the essential criteria, 30 for the desirable ones - and the interview shortlist is taken from the top - it can't be
              reordered by hand.
            </p>
          </div>
          {canEdit && (
            <Button onClick={() => run(() => staffClient.post(base), 'Committee set up - add the members and submit the committee to the DHRA.')} loading={busy}>
              <Users size={16} /> Set up committee
            </Button>
          )}
        </div>
        {unverified}
        <Alert type="error" message={error} />
      </Card>
    );
  }

  const stage = exercise.status;

  const saveCriteria = (criteria) => run(() => staffClient.patch(base, { criteria }), 'Assessment sheet saved.');
  const addMember = async (form) => Boolean(await run(() => staffClient.post(`${base}/members`, form), `${form.name} added.`));
  const removeMember = async (m) => {
    if (await confirm(`Remove ${m.name} from the committee?`, { title: 'Remove member', confirmLabel: 'Remove', danger: true })) {
      run(() => staffClient.delete(`${base}/members/${m.id}`));
    }
  };
  const makeChair = (m) => run(() => staffClient.patch(`${base}/members/${m.id}`, { isChair: true }), `${m.name} now chairs the committee.`);
  const setSecretary = (m, on) => run(() => staffClient.patch(`${base}/members/${m.id}`, { isSecretary: on }),
    on ? `${m.name} is now the committee's secretary.` : `${m.name} is no longer the secretary.`);
  const reissue = async (m) => {
    if (!(await confirm(`Send ${m.name} a new link? Their current link stops working.`, { title: 'New link', confirmLabel: 'Send new link' }))) return;
    const result = await run(() => staffClient.post(`${base}/members/${m.id}/link`), (d) => (d.emailed ? `New link emailed to ${m.name}.` : `Couldn't email ${m.name} - share the link below.`));
    if (result && !result.emailed) setLinks([{ name: m.name, url: result.url }]);
  };
  const addRater = (c, memberId) => run(() => staffClient.post(`${base}/assignments`, { memberId, applicationId: c.applicationId }),
    `Rater added for ${c.candidateName} and emailed.`);
  const setActingChair = (row, memberId) => run(() => staffClient.put(`${base}/acting-chairs`, { applicationId: row.applicationId, memberId }),
    memberId ? `Acting chair named for ${row.candidateName} and emailed.` : `Acting chair cleared for ${row.candidateName}.`);
  const openRating = async () => {
    if (!(await confirm('Open rating? Applicants are assigned, and every member is emailed their private link.', { title: 'Open rating', confirmLabel: 'Open rating' }))) return;
    const result = await run(() => staffClient.post(`${base}/open`), (d) => `Rating is open: ${d.applicants} applicants, ${d.assignments} assignments.`);
    if (result?.links) setLinks(result.links.filter((l) => !l.emailed));
  };
  const submitNomination = async () => {
    if (!(await confirm('Send the committee to the DHRA for approval? The members can\'t be changed by HR while it is with them.', { title: 'Submit for approval', confirmLabel: 'Submit' }))) return;
    run(() => staffClient.post(`${base}/nomination/submit`), 'Sent to the DHRA for approval.');
  };
  const approveNomination = async () => {
    if (!(await confirm('Approve this shortlisting committee? The chair and the secretary get their links: the secretary locks the assessment sheet, and the chair then opens rating.', { title: 'Approve committee', confirmLabel: 'Approve' }))) return;
    run(() => staffClient.post(`${base}/nomination/approve`), 'Committee approved.');
  };
  // The committee's joint review deadline (UAT, 3 Dec 2026), after each
  // member's own rating deadline; editable until the exercise closes.
  const moderationDeadlineField = (
    <label style={hintText}>Joint committee review ends (optional)
      <input type="datetime-local" defaultValue={toLocalInput(exercise.moderationDeadline)} style={{ ...inputStyle, display: 'block' }} disabled={!canEdit}
        onBlur={(e) => toLocalInput(exercise.moderationDeadline) !== e.target.value
          && run(() => staffClient.patch(base, { moderationDeadline: e.target.value ? new Date(e.target.value).toISOString() : null }))} />
    </label>
  );
  const accessEnd = (
    <label style={hintText}>Members' access ends (optional - it always ends when the exercise closes)
      <input type="datetime-local" defaultValue={toLocalInput(exercise.accessExpiresAt)} style={{ ...inputStyle, display: 'block' }} disabled={!canEdit}
        onBlur={(e) => run(() => staffClient.patch(base, { accessExpiresAt: e.target.value ? new Date(e.target.value).toISOString() : null }))} />
    </label>
  );
  const startModeration = async (force = false) => {
    setBusy(true); setError(''); setMessage('');
    try {
      const res = await staffClient.post(`${base}/moderation`, { force });
      setData(res.data);
      setMessage('Rating closed. The joint review is open: every member sees the scores and may change their own vote on a disputed item, with a reason; the chair rules on what is still split.');
      onChanged?.();
    } catch (err) {
      if (err.response?.data?.code === 'MEMBERS_NOT_SUBMITTED') {
        setBusy(false);
        if (await confirm(`${err.response.data.error}. Close rating anyway?`, { title: 'Members still rating', confirmLabel: 'Close rating', danger: true })) startModeration(true);
        return;
      }
      setError(reportError(err, 'Could not close rating'));
    } finally {
      setBusy(false);
    }
  };
  const closeExercise = async () => {
    if (await confirm('Close the exercise? The committee\'s ranking becomes final, and everyone it passed is the proposed interview shortlist.', { title: 'Close exercise', confirmLabel: 'Close exercise' })) {
      run(() => staffClient.post(`${base}/close`), 'Exercise closed - the ranking is final.');
    }
  };
  // A Principal HR Officer or Manager sends the result on (send-to-dhra).
  const canSend = (ROLE_RANK[staffRole] || 0) >= ROLE_RANK.Principal_HR_Officer;
  const sendToDhra = async () => {
    const n = exercise.passedToSend;
    if (!(await confirm(`Send the shortlist - the ${n} applicant(s) the committee passed, in its order - to the DHRA to present to EXCO? Candidates hear nothing until EXCO's decision is recorded.`, { title: 'Send to the DHRA', confirmLabel: 'Send to the DHRA' }))) return;
    run(() => staffClient.post(`${base}/send-to-dhra`), (d) => `The shortlist (${d.sent} candidate(s)) has been sent to the DHRA. Record EXCO's decision on the Interviews tab once it is made.`);
  };

  return (
    <Card accent="var(--color-primary)">
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
        <strong style={{ display: 'flex', gap: 8, alignItems: 'center' }}><Users size={18} /> Shortlisting committee</strong>
        <StatusBadge status={stage} label={STAGE_LABELS[stage]} />
      </div>
      <Alert type="error" message={error} />
      <Alert type="success" message={message} />
      {stage !== 'Closed' && unverified}
      {links.length > 0 && (
        <div style={{ background: 'var(--color-bg-subtle)', borderRadius: 'var(--radius-sm)', padding: '8px 12px', marginBottom: 12 }}>
          <span style={sectionLabel}>Links to share by hand (private to each member)</span>
          {links.map((l) => (
            <div key={l.url} style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4 }}>
              <span style={{ fontSize: 13, width: 140, flexShrink: 0 }}>{l.name}</span>
              <input readOnly value={l.url} onFocus={(e) => e.target.select()} style={{ ...inputStyle, flex: 1, fontSize: 12 }} aria-label={`Link for ${l.name}`} />
            </div>
          ))}
        </div>
      )}

      {stage === 'Setup' && (
        <>
          {/* 16 Dec 2026: the members and the DHRA's approval first; the sheet
              is the committee's to prepare, folded below for HR to step in. */}
          {(() => {
            const membersEditable = exercise.nominationStatus === 'Submitted' ? isDhra : canEdit;
            return (
              <MembersEditor members={exercise.members} editable={membersEditable} busy={busy} internalDomains={data.internalDomains}
                onAdd={addMember} onRemove={removeMember} onMakeChair={membersEditable ? makeChair : null} onSetSecretary={membersEditable ? setSecretary : null} />
            );
          })()}
          <SeatHandovers kind="Shortlisting" seats={exercise.members} former={exercise.formerMembers} handovers={exercise.handovers}
            staffRole={staffRole} internalDomains={data.internalDomains} open={exercise.nominationStatus === 'Approved'} onChanged={() => { load(); onChanged?.(); }} />
          <NominationPanel exercise={exercise} canEdit={canEdit} isDhra={isDhra} busy={busy}
            onSubmit={submitNomination} onApprove={approveNomination} onReturn={() => setReturning(true)} />
          {canEdit && <div style={{ marginBottom: 12 }}>{accessEnd}</div>}
          {canEdit && (
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 16 }}>
              <label style={hintText}>Raters per applicant
                <input type="number" min="3" max="15" defaultValue={exercise.ratersPerApplicant} disabled={Boolean(exercise.sheetLockedAt)} style={{ ...inputStyle, display: 'block', width: 90 }}
                  onBlur={(e) => Number(e.target.value) !== exercise.ratersPerApplicant && run(() => staffClient.patch(base, { ratersPerApplicant: Number(e.target.value) }))} />
              </label>
              <label style={hintText}>Calibration set (rated by everyone)
                <input type="number" min="0" max="50" defaultValue={exercise.calibrationCount} disabled={Boolean(exercise.sheetLockedAt)} style={{ ...inputStyle, display: 'block', width: 90 }}
                  onBlur={(e) => Number(e.target.value) !== exercise.calibrationCount && run(() => staffClient.patch(base, { calibrationCount: Number(e.target.value) }))} />
              </label>
              <label style={hintText}>Each member's ratings due (optional)
                <input type="datetime-local" defaultValue={toLocalInput(exercise.ratingDeadline)} style={{ ...inputStyle, display: 'block' }}
                  onBlur={(e) => run(() => staffClient.patch(base, { ratingDeadline: e.target.value ? new Date(e.target.value).toISOString() : null }))} />
              </label>
              {moderationDeadlineField}
              <span style={{ ...hintText, flex: '1 1 220px' }}>
                With more members than raters per applicant, each applicant goes to a sub-panel, after a calibration set everyone rates (drawn at random when rating opens).
              </span>
            </div>
          )}
          <SheetSection noun="assessment sheet" who="committee" lockedAt={exercise.sheetLockedAt} lockedBy={exercise.sheetLockedBy} canTakeOver={canEdit}>
            <CriteriaEditor criteria={exercise.criteria} onSave={saveCriteria} saving={busy} readOnly={!canEdit || Boolean(exercise.sheetLockedAt)} />
            <SheetLock lockedAt={exercise.sheetLockedAt} lockedBy={exercise.sheetLockedBy} noun="assessment sheet" busy={busy}
              onLock={canEdit ? () => run(() => staffClient.post(`${base}/sheet/lock`), 'Assessment sheet locked.') : null}
              onUnlock={canEdit ? () => run(() => staffClient.delete(`${base}/sheet/lock`), 'Assessment sheet unlocked - it can be changed again.') : null} />
          </SheetSection>
          {canEdit && exercise.nominationStatus === 'Approved' && (
            <>
              <p style={{ ...hintText, marginTop: 0 }}>
                The chair opens rating from their link once the sheet is locked; you can open it here too.
              </p>
              <Button onClick={openRating} loading={busy} loadingText="Opening..." disabled={!exercise.sheetLockedAt}>
                <Send size={16} /> Open rating ({data.poolCount} applicants)
              </Button>
              {!exercise.sheetLockedAt && <span style={{ ...hintText, marginLeft: 8 }}>Lock the assessment sheet first.</span>}
            </>
          )}
          {returning && (
            <ReasonDialog title="Return the committee to HR" intro="HR will see your reason and can change the members and submit again."
              confirmLabel="Return" onClose={() => setReturning(false)}
              onSubmit={async (reason) => {
                const res = await staffClient.post(`${base}/nomination/return`, { reason });
                setData(res.data); setReturning(false); setMessage('Committee returned to HR.'); onChanged?.();
              }} />
          )}
        </>
      )}

      {stage === 'Rating' && (
        <>
          <p style={{ ...hintText, fontSize: 13 }}>
            Members are rating through their private links, blind to each other. You'll see the ranking once rating closes.
            {exercise.ratingDeadline && ` Ratings due: ${showDateTime(exercise.ratingDeadline)}.`}
            {exercise.moderationDeadline && ` Joint review ends: ${showDateTime(exercise.moderationDeadline)}.`}
          </p>
          <MembersEditor members={exercise.members} editable={false} busy={busy}
            onMakeChair={canEdit ? makeChair : null} onSetSecretary={canEdit ? setSecretary : null} onReissue={canEdit ? reissue : null} />
          <SeatHandovers kind="Shortlisting" seats={exercise.members} former={exercise.formerMembers} handovers={exercise.handovers}
            staffRole={staffRole} internalDomains={data.internalDomains} open={true} onChanged={() => { load(); onChanged?.(); }} />
          {canEdit && <CoverageList coverage={exercise.coverage} onAdd={addRater} busy={busy} />}
          {canEdit && <div style={{ margin: '12px 0', display: 'flex', gap: 12, flexWrap: 'wrap' }}>{moderationDeadlineField}{accessEnd}</div>}
          {canEdit && (
            <Button onClick={() => startModeration(false)} loading={busy}>
              <Lock size={16} /> Close rating and start moderation
            </Button>
          )}
        </>
      )}

      {(stage === 'Moderation' || stage === 'Closed') && (
        <>
          {stage === 'Moderation' && (
            <>
              <p style={{ ...hintText, fontSize: 13 }}>
                {exercise.disputedCount > 0
                  ? `${exercise.disputedCount} applicant(s) have essential criteria the committee couldn't agree on, or too few raters. The joint review runs in two steps: a discussion, in which members - the chair too - may change their own vote with a reason; then, once the chair ends it on their link, the chair's rulings on what is still split (an acting chair you name rules where the chair stood down). The ranking updates as they do.`
                  : 'Nothing is in dispute. Close the exercise to make the ranking final.'}
              </p>
              {exercise.disputedCount > 0 && (exercise.scoring || 2) >= 2 && (
                <p style={{ fontSize: 13, margin: '0 0 12px' }}>
                  <strong>Now:</strong>{' '}
                  {exercise.rulingStartedAt
                    ? `Step 2, the chair's rulings - ${exercise.rulingStartedBy || 'the chair'} ended the discussion ${showDateTime(exercise.rulingStartedAt)}; votes are closed.`
                    : 'Step 1, the discussion - members can change their votes until the chair ends it on their link.'}
                </p>
              )}
              <MembersEditor members={exercise.members} editable={false} busy={busy}
                onMakeChair={canEdit ? makeChair : null} onSetSecretary={canEdit ? setSecretary : null} onReissue={canEdit ? reissue : null} />
              <SeatHandovers kind="Shortlisting" seats={exercise.members} former={exercise.formerMembers} handovers={exercise.handovers}
                staffRole={staffRole} internalDomains={data.internalDomains} open onChanged={() => { load(); onChanged?.(); }} />
              {canEdit && <div style={{ marginBottom: 12 }}>{moderationDeadlineField}</div>}
            </>
          )}
          <ResultsTable exercise={exercise} canEdit={canEdit} onActingChair={setActingChair} busy={busy} />
          {stage === 'Moderation' && canEdit && (
            <Button onClick={closeExercise} loading={busy} disabled={exercise.disputedCount > 0}>
              <Gavel size={16} /> Close exercise
            </Button>
          )}
          {stage === 'Closed' && (
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', margin: '4px 0 12px' }}>
              <ReportButton url={`/api/documents/vacancies/${vacancy.id}/shortlisting-report`} title="Shortlisting report">Open the shortlisting report</ReportButton>
              <span style={hintText}>The committee, the criteria, each applicant's points and the recommendation. Members sign it on their links; the Word copy is unsigned, for signing outside the system. Its wording is on the Templates page.</span>
            </div>
          )}
          {stage === 'Closed' && (
            <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
              {exercise.approvedCount > 0 ? (
                <Alert type="success" message={exercise.sentToDhra
                  ? `The shortlist was sent to the DHRA${exercise.sentToDhra.by ? ` by ${exercise.sentToDhra.by.name}` : ''} on ${showDateTime(exercise.sentToDhra.at)}. EXCO's decision is recorded on the Interviews tab.`
                  : 'The interview shortlist from this ranking has gone forward.'} />
              ) : exercise.passedToSend > 0 ? (
                <>
                  <span style={{ ...hintText, flex: '1 1 260px' }}>
                    The proposed interview shortlist is everyone the committee passed: {exercise.passedToSend} applicant(s), in its order.
                    {canSend
                      ? ' Review the result, then send it to the DHRA to present to EXCO. EXCO\'s decision is the only approval.'
                      : ' A Principal HR Officer or Manager reviews it and sends it to the DHRA to present to EXCO.'}
                  </span>
                  {canSend && (
                    <Button onClick={sendToDhra} loading={busy}>
                      <ListChecks size={16} /> Send to the DHRA
                    </Button>
                  )}
                </>
              ) : (
                <Alert type="warning" message="Nobody the committee passed is still in the pool, so there is no shortlist to send. Close the vacancy, and readvertise it if the post is still needed." />
              )}
            </div>
          )}
        </>
      )}
    </Card>
  );
}
