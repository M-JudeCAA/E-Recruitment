import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, FileText, Printer, X } from 'lucide-react';
import staffClient from '../models/staffApiClient';
import { documentPage, printDocument } from '../utils/printDocument';
import { showDateTime } from '../utils/dates';
import Spinner from './Spinner';
import Button from './Button';

// An exercise's report (shortlisting, interview, cut-off stage) as HR sees
// it, in the page. Two copies, never edited in the system:
//  - the signed copy: the report frozen when the exercise closed, with each
//    member's electronic signature beside their name (or "Awaiting
//    signature"). Printed with the browser's "Save as PDF".
//  - the Word copy (.docx): the same report with the signature cells left
//    blank, for HR to adjust and sign outside the system - the final report
//    that goes to EXCO is then attached with EXCO's decision.
// `url` is the report's API address (GET /api/documents/...); the Word copy
// is the same address with ?format=docx (&preview=1 for its preview).

const withQuery = (url, query) => `${url}${url.includes('?') ? '&' : '?'}${query}`;

function filenameFrom(disposition, fallback) {
  const match = /filename="([^"]+)"/.exec(disposition || '');
  return match ? match[1] : fallback;
}

/** "Signed by 3 of 5" and who is still to sign. */
export function SigningStatus({ signing }) {
  if (!signing) {
    return <p className="ws-note" style={{ margin: 0 }}>This report is generated as it stands - the exercise closed before reports were signed in the system.</p>;
  }
  const waiting = signing.signers.filter((s) => !s.signedAt);
  return (
    <div style={{ fontSize: 13 }}>
      <strong>{signing.complete ? `Signed by all ${signing.signers.length}` : `Signed by ${signing.signedCount} of ${signing.signers.length}`}</strong>
      <span className="ws-note"> - version {signing.version}, frozen {showDateTime(signing.frozenAt)}</span>
      {waiting.length > 0 && (
        <div className="ws-note">Still to sign: {waiting.map((s) => `${s.name} (${s.role})`).join(', ')}. They are reminded each working morning.</div>
      )}
    </div>
  );
}

export default function ReportViewer({ url, title: fallbackTitle = 'Report', onClose }) {
  const [tab, setTab] = useState('signed');
  const [report, setReport] = useState(null);
  const [word, setWord] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    staffClient.get(url)
      .then((res) => { if (live) setReport(res.data); })
      .catch((err) => { if (live) setError(err.response?.data?.error || 'Could not open the report'); });
    return () => { live = false; };
  }, [url]);

  useEffect(() => {
    if (tab !== 'word' || word) return undefined;
    let live = true;
    staffClient.get(withQuery(url, 'format=docx&preview=1'))
      .then((res) => { if (live) setWord(res.data); })
      .catch((err) => { if (live) setError(err.response?.data?.error || 'Could not show the Word copy'); });
    return () => { live = false; };
  }, [tab, url, word]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const title = report?.title || fallbackTitle;

  const print = () => {
    if (report && !printDocument(title, report.html)) setError('Your browser blocked the print window - allow pop-ups for this site.');
  };

  const downloadWord = async () => {
    setBusy(true); setError('');
    try {
      const res = await staffClient.get(withQuery(url, 'format=docx'), { responseType: 'blob' });
      const href = URL.createObjectURL(res.data);
      const link = document.createElement('a');
      link.href = href;
      link.download = filenameFrom(res.headers?.['content-disposition'], `${title}.docx`);
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(href);
    } catch {
      setError('Could not download the Word copy');
    } finally {
      setBusy(false);
    }
  };

  const shown = tab === 'signed' ? report : word;
  let body;
  if (error && !shown) {
    body = <div className="doc-viewer-msg"><FileText size={40} aria-hidden="true" /><p>{error}</p></div>;
  } else if (!shown) {
    body = <div className="doc-viewer-msg"><Spinner size={24} /><p className="ws-note">Opening the report...</p></div>;
  } else {
    body = <iframe className="doc-viewer-frame paper" sandbox="" title={tab === 'signed' ? 'Signed copy' : 'Word copy'} srcDoc={documentPage(title, shown.html, { printButton: false })} />;
  }

  return createPortal(
    <div className="modal-overlay doc-viewer-overlay" onClick={(e) => { e.stopPropagation(); if (e.target === e.currentTarget) onClose(); }}>
      <div className="doc-viewer" role="dialog" aria-modal="true" aria-label={title}>
        <div className="doc-viewer-h">
          <h2 title={title}>{title}</h2>
          <div className="doc-viewer-actions">
            <button type="button" className="ws-icon-btn" onClick={onClose} aria-label="Close"><X size={18} /></button>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', padding: '8px 18px', borderBottom: '1px solid var(--color-border)' }}>
          <div role="tablist" aria-label="Copy" style={{ display: 'flex', gap: 6 }}>
            <button type="button" role="tab" aria-selected={tab === 'signed'} className={`doc-viewer-btn${tab === 'signed' ? ' primary' : ''}`} onClick={() => setTab('signed')}>Signed copy (PDF)</button>
            <button type="button" role="tab" aria-selected={tab === 'word'} className={`doc-viewer-btn${tab === 'word' ? ' primary' : ''}`} onClick={() => setTab('word')}>Word copy (unsigned)</button>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            {tab === 'signed'
              ? <Button variant="secondary" onClick={print} disabled={!report}><Printer size={14} /> Print or save as PDF</Button>
              : <Button variant="secondary" onClick={downloadWord} loading={busy} loadingText="Preparing..."><Download size={14} /> Download .docx</Button>}
          </div>
        </div>
        <div style={{ padding: '8px 18px', borderBottom: '1px solid var(--color-border)' }}>
          {tab === 'signed'
            ? (report ? <SigningStatus signing={report.signing} /> : null)
            : <p className="ws-note" style={{ margin: 0 }}>The Word copy has no signatures: adjust it if needed and have it signed outside the system. Attach the final report with EXCO&apos;s decision.</p>}
          {error && shown && <p role="alert" style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--color-danger)' }}>{error}</p>}
        </div>
        <div className="doc-viewer-b">{body}</div>
      </div>
    </div>,
    document.body
  );
}

/** A button that opens the report viewer. */
export function ReportButton({ url, title, children, variant = 'secondary' }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <Button variant={variant} onClick={() => setOpen(true)}><FileText size={14} /> {children}</Button>
      {open && <ReportViewer url={url} title={title} onClose={close} />}
    </>
  );
}
