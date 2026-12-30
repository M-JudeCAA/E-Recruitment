import { useRef, useState } from 'react';
import { Paperclip, X } from 'lucide-react';
import client from '../models/apiClient';
import DocumentLink from './DocumentLink';
import Button from './Button';

// The proof on one profile entry - a testimonial or admission letter for a
// qualification still being studied, a letter for a certification under way,
// a certificate of attendance for a training: one file (PDF, Word, JPG or
// PNG, up to 10 MB), a new one replacing it. Uploaded to `${path}/${id}/proof`
// once the entry is saved (it needs its id). onChange({ proofUrl, proofName }).
const MAX_BYTES = 10 * 1024 * 1024;
const ACCEPT = '.pdf,.doc,.docx,.jpg,.jpeg,.png';

export default function EntryProof({ path, id, proofUrl, proofName, label, hint, required, onChange }) {
  const input = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const upload = async (file) => {
    setError('');
    if (!file) return;
    if (file.size > MAX_BYTES) { setError('The file is larger than 10 MB.'); return; }
    const body = new FormData();
    body.append('document', file);
    setBusy(true);
    try {
      const res = await client.post(`${path}/${id}/proof`, body, { timeout: 120000 });
      onChange({ proofUrl: res.data.proofUrl, proofName: res.data.proofName });
    } catch (err) {
      setError(err.response?.data?.error || 'Could not attach the file. Try again.');
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };

  const remove = async () => {
    setError('');
    setBusy(true);
    try {
      await client.delete(`${path}/${id}/proof`);
      onChange({ proofUrl: '', proofName: '' });
    } catch (err) {
      setError(err.response?.data?.error || 'Could not remove the file.');
    } finally {
      setBusy(false);
    }
  };

  const missing = required && !proofUrl;
  return (
    <div style={{ marginTop: 4, marginBottom: 12, padding: '8px 10px', borderRadius: 'var(--radius-sm)', border: `1px ${missing ? 'solid var(--color-warning)' : 'dashed var(--color-border)'}` }}>
      <div style={{ fontSize: 13, fontWeight: 600 }}>
        {label}{required && <span style={{ color: 'var(--color-primary)', marginLeft: 4 }}>*</span>}
      </div>
      {hint && <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{hint}</div>}
      {!id ? (
        <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 4 }}>Fill in the fields above first - you can attach the file once the entry is saved.</div>
      ) : (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
          {proofUrl && (
            <>
              <DocumentLink url={proofUrl} name={proofName || 'Proof'} audience="candidate">{proofName || 'View file'}</DocumentLink>
              <button type="button" className="ws-icon-btn" aria-label="Remove the file" title="Remove" disabled={busy} onClick={remove}><X size={14} /></button>
            </>
          )}
          <input ref={input} type="file" accept={ACCEPT} hidden onChange={(e) => upload(e.target.files?.[0])} />
          <Button type="button" variant="ghost" loading={busy} loadingText="Uploading..." onClick={() => input.current?.click()}>
            <Paperclip size={14} /> {proofUrl ? 'Replace file' : 'Attach a file'}
          </Button>
          <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>PDF, Word, JPG or PNG, up to 10 MB</span>
        </div>
      )}
      {missing && id && <div style={{ fontSize: 12, color: 'var(--color-warning)', marginTop: 4 }}>Needed before you can submit an application.</div>}
      {error && <div role="alert" style={{ fontSize: 12, color: 'var(--color-danger)', marginTop: 4 }}>{error}</div>}
    </div>
  );
}
