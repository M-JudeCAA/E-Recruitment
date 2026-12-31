import React, { useState } from 'react';
import Button from '../Button';
import Alert from '../Alert';
import DocumentLink from '../DocumentLink';
import { inputStyle, hintText, chipStyle } from './formStyles';
import { totalOf, complete, validMark, formatScore, TOTAL_MARKS } from '../../utils/interviewPanel';

// The secretary (the chair when there is none, HR as a fallback) enters each
// panelist's oral interview marks for one candidate from the signed paper
// score sheets (31 Dec 2026, the director's remarks). The sheets are attached
// the first time for the candidate; changing marks already entered needs the
// reason, kept with the change. Every panelist then confirms the marks
// entered for them on their own link. See backend
// interviewPanelController.enterPanelistMarks.

const STATE_LABEL = { notStarted: 'Not entered', submitted: 'Entered', stoodDown: 'Stood down', draft: 'Saved, not submitted' };
const MIN_REASON = 10;

function EntryForm({ candidateName, criteria, entry, sheetOnFile, sheet, url, client, onSaved, onCancel, reportError }) {
  const entered = entry.state === 'submitted';
  const [marks, setMarks] = useState(entry.marks || {});
  const [comment, setComment] = useState(entry.comment || '');
  const [reason, setReason] = useState('');
  const [standingDown, setStandingDown] = useState(false);
  const [standDown, setStandDown] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const changed = entered && criteria.some((c) => Number(entry.marks?.[c.id]) !== Number(marks[c.id]));
  const needsSheet = !sheet && !sheetOnFile;
  const save = async () => {
    setBusy(true); setError('');
    const body = new FormData();
    if (standingDown) {
      body.append('standDown', standDown);
    } else {
      body.append('marks', JSON.stringify(Object.fromEntries(criteria.map((c) => [c.id, Number(marks[c.id])]))));
      if (comment) body.append('comment', comment);
      if (changed) body.append('reason', reason);
    }
    if (sheet) body.append('sheet', sheet);
    try {
      await client.put(url, body);
      await onSaved();
    } catch (err) {
      setError(reportError(err, `Could not save ${entry.name}'s marks`));
    } finally {
      setBusy(false);
    }
  };
  const ready = standingDown
    ? standDown.trim().length >= 3
    : complete(criteria, marks) && (!changed || reason.trim().length >= MIN_REASON);
  return (
    <div style={{ display: 'grid', gap: 8, padding: '8px 0' }}>
      <Alert type="error" message={error} />
      {!standingDown && (
        <>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            {criteria.map((c) => {
              const value = marks[c.id] ?? '';
              const bad = value !== '' && !validMark(c, value);
              return (
                <label key={c.id} style={{ display: 'grid', gap: 4, fontSize: 13 }}>
                  <span>{c.label} <span style={hintText}>/ {c.maxMarks}</span></span>
                  <input type="number" inputMode="decimal" min={0} max={c.maxMarks} step={0.5} value={value}
                    aria-label={`${entry.name}'s marks for ${c.label}, ${candidateName}`}
                    onChange={(e) => setMarks({ ...marks, [c.id]: e.target.value })}
                    style={{ ...inputStyle, width: 90, borderColor: bad ? 'var(--color-danger)' : undefined }} />
                </label>
              );
            })}
          </div>
          <strong style={{ fontSize: 14 }}>Total: {formatScore(totalOf(criteria, marks))} / {TOTAL_MARKS}</strong>
          <input aria-label={`${entry.name}'s comment on ${candidateName}`} placeholder="Their comment, from the sheet (optional)" value={comment}
            onChange={(e) => setComment(e.target.value)} style={inputStyle} />
          {changed && (
            <input aria-label={`Why ${entry.name}'s marks are being changed`} placeholder="Why the marks are being changed (kept, and printed in the report)"
              value={reason} onChange={(e) => setReason(e.target.value)} style={inputStyle} />
          )}
          {changed && reason.trim().length > 0 && reason.trim().length < MIN_REASON && <span style={hintText}>Give a reason of at least {MIN_REASON} characters.</span>}
        </>
      )}
      {standingDown && (
        <input aria-label={`Why ${entry.name} stood down for ${candidateName}`} placeholder="Why they stood down for this candidate"
          value={standDown} onChange={(e) => setStandDown(e.target.value)} style={inputStyle} />
      )}
      {needsSheet && <span style={{ ...hintText, color: 'var(--color-danger)' }}>Attach the signed score sheets above first.</span>}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Button onClick={save} loading={busy} disabled={!ready || needsSheet} style={{ padding: '4px 12px' }}>Save</Button>
        <Button variant="ghost" onClick={() => setStandingDown(!standingDown)} disabled={busy} style={{ padding: '4px 12px' }}>
          {standingDown ? 'Enter marks instead' : 'They stood down'}
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={busy} style={{ padding: '4px 12px' }}>Cancel</Button>
      </div>
    </div>
  );
}

export default function PanelistMarksEntry({ candidateName, criteria, entries, sheetName, sheetUrl, audience = 'staff', urlFor, client, onSaved, reportError }) {
  const [open, setOpen] = useState(null);
  const [sheet, setSheet] = useState(null);
  const cell = { padding: '6px 8px', borderTop: '1px solid var(--color-border)', textAlign: 'left', verticalAlign: 'top', fontSize: 13 };
  const saved = async () => { setOpen(null); setSheet(null); await onSaved(); };
  return (
    <div>
      <div style={{ display: 'grid', gap: 4, marginBottom: 8 }}>
        <span style={{ fontSize: 13 }}>
          Signed score sheets:{' '}
          {sheetName
            ? (sheetUrl ? <DocumentLink url={sheetUrl} audience={audience} name={sheetName} /> : <strong>{sheetName}</strong>)
            : <span style={{ color: 'var(--color-danger)' }}>not attached yet</span>}
        </span>
        <input type="file" accept=".pdf,.jpg,.jpeg,.png" aria-label={`Panelists' signed score sheets for ${candidateName}`}
          onChange={(e) => setSheet(e.target.files?.[0] || null)} style={{ fontSize: 12 }} />
        <span style={hintText}>{sheetName ? 'A file chosen here replaces the sheets on file when you next save.' : 'Attach them with the first marks you enter (one file, all the panelists\' sheets).'}</span>
      </div>
      <table style={{ borderCollapse: 'collapse', width: '100%' }}>
        <thead>
          <tr>{['Panelist', 'Marks', 'Total', ''].map((h) => <th key={h} style={{ ...cell, borderTop: 'none', fontWeight: 600 }}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <React.Fragment key={e.panelistId}>
              <tr>
                <td style={cell}><strong>{e.name}</strong>{e.enteredBy && <span style={{ display: 'block', ...hintText }}>entered by {e.enteredBy}</span>}</td>
                <td style={cell}>
                  {e.state === 'stoodDown' ? `Stood down: ${e.standDownReason || ''}`
                    : e.state === 'submitted' ? criteria.map((c) => `${c.label} ${formatScore(e.marks?.[c.id])}`).join(' · ')
                      : <span style={{ color: 'var(--color-danger)' }}>{STATE_LABEL[e.state] || e.state}</span>}
                </td>
                <td style={cell}>{e.total != null && e.state === 'submitted' ? <strong>{formatScore(e.total)}</strong> : '-'}</td>
                <td style={cell}>
                  {e.inheritedFrom
                    ? <span style={hintText}>Scored by {e.inheritedFrom} before the handover - it stands</span>
                    : open !== e.panelistId && (
                      <button type="button" style={chipStyle(false)} onClick={() => setOpen(e.panelistId)}
                        aria-label={`${e.state === 'notStarted' ? 'Enter' : 'Change'} ${e.name}'s marks for ${candidateName}`}>
                        {e.state === 'notStarted' ? 'Enter' : 'Change'}
                      </button>
                    )}
                </td>
              </tr>
              {open === e.panelistId && (
                <tr>
                  <td colSpan={4} style={{ ...cell, borderTop: 'none' }}>
                    <EntryForm candidateName={candidateName} criteria={criteria} entry={e} sheetOnFile={Boolean(sheetName)} sheet={sheet}
                      url={urlFor(e.panelistId)} client={client} onSaved={saved} onCancel={() => setOpen(null)} reportError={reportError} />
                  </td>
                </tr>
              )}
            </React.Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
