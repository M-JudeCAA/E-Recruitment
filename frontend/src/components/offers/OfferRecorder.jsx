import React, { useState } from 'react';
import staffClient from '../../models/staffApiClient';
import Modal from '../Modal';
import Button from '../Button';
import TextField from '../TextField';
import TextArea from '../TextArea';
import Alert from '../Alert';
import { useReportError } from '../ErrorDialog';
import { hintText, sectionLabel } from '../interviews/formStyles';

// Offers made outside the system (31 Dec 2026, the director's remarks): HR
// writes the letter and the candidate answers it outside. HR records the
// offer once made - the letter as sent, the day - and the candidate's answer
// with it, or later on the offer (AnswerRecorder). Backend
// offerController.recordOffer / recordAnswer.

const today = () => new Date().toLocaleDateString('en-CA');
const ACCEPT = '.pdf,.doc,.docx,.jpg,.jpeg,.png';

function Choice({ value, onChange, options, name }) {
  return (
    <div role="radiogroup" style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginBottom: 12 }}>
      {options.map(([key, label]) => (
        <label key={key} style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 14 }}>
          <input type="radio" name={name} checked={value === key} onChange={() => onChange(key)} /> {label}
        </label>
      ))}
    </div>
  );
}

function FilePick({ label, hint, required, onPick }) {
  return (
    <label style={{ display: 'block', marginBottom: 14 }}>
      <span style={sectionLabel}>{label}{required && <span style={{ color: 'var(--color-primary)', marginLeft: 4 }}>*</span>}</span>
      <input type="file" accept={ACCEPT} aria-label={label} onChange={(e) => onPick(e.target.files?.[0] || null)} style={{ display: 'block', fontSize: 13, marginTop: 4 }} />
      {hint && <span style={{ ...hintText, display: 'block', marginTop: 4 }}>{hint}</span>}
    </label>
  );
}

// The candidate's answer - shared by both dialogs.
function AnswerFields({ answer, setAnswer, allowWaiting }) {
  const set = (k) => (v) => setAnswer({ ...answer, [k]: v });
  return (
    <>
      <span style={sectionLabel}>The candidate&apos;s answer</span>
      <Choice name="offer-answer" value={answer.outcome} onChange={set('outcome')}
        options={[...(allowWaiting ? [['Waiting', 'Not answered yet']] : []), ['Accepted', 'Accepted'], ['Declined', 'Declined']]} />
      {answer.outcome !== 'Waiting' && (
        <>
          <TextField label="Answered on" type="date" required max={today()} value={answer.answeredOn} onChange={(e) => set('answeredOn')(e.target.value)} />
          {answer.outcome === 'Declined' && (
            <TextArea label="Reason they gave (optional)" value={answer.declineReason} onChange={(e) => set('declineReason')(e.target.value)} />
          )}
          <FilePick label={answer.outcome === 'Accepted' ? 'Signed acceptance (optional)' : 'Their reply (optional)'}
            hint="The candidate's signed acceptance or letter, if you have one." onPick={set('acceptance')} />
          <p style={{ ...hintText, marginTop: 0 }}>
            {answer.outcome === 'Accepted'
              ? 'The post is counted as filled; mark them hired once the appointing instrument is signed.'
              : 'The next reserve on the merit list moves up to Primary, unless the vacancy is already filled.'}
          </p>
        </>
      )}
    </>
  );
}

const blankAnswer = (outcome) => ({ outcome, answeredOn: today(), declineReason: '', acceptance: null });
const appendAnswer = (form, answer) => {
  form.append('outcome', answer.outcome);
  if (answer.outcome === 'Waiting') return;
  form.append('answeredOn', answer.answeredOn);
  if (answer.outcome === 'Declined' && answer.declineReason.trim()) form.append('declineReason', answer.declineReason.trim());
  if (answer.acceptance) form.append('acceptance', answer.acceptance);
};

/** Recording an offer made outside the system, for a Primary candidate. */
export default function OfferRecorder({ applicationId, candidateName, onClose, onSaved }) {
  const reportError = useReportError();
  const [offeredOn, setOfferedOn] = useState(today());
  const [startDate, setStartDate] = useState('');
  const [letter, setLetter] = useState(null);
  const [answer, setAnswer] = useState(blankAnswer('Waiting'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const ready = letter && offeredOn && (answer.outcome === 'Waiting' || answer.answeredOn);

  const save = async () => {
    setBusy(true); setError('');
    const form = new FormData();
    form.append('offeredOn', offeredOn);
    if (startDate) form.append('startDate', startDate);
    form.append('letter', letter);
    appendAnswer(form, answer);
    try {
      await staffClient.post(`/api/applications/${applicationId}/offer-record`, form);
      onSaved?.(answer.outcome);
      onClose();
    } catch (err) {
      // The offer itself may have been recorded with the answer refused.
      if (err.response?.data?.offerRecorded) { onSaved?.('Waiting'); }
      setError(reportError(err, 'Could not record the offer'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Record the offer${candidateName ? ` to ${candidateName}` : ''}`} onClose={onClose} footer={<>
      <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
      <Button onClick={save} loading={busy} loadingText="Recording..." disabled={!ready}>Record offer</Button>
    </>}>
      <Alert type="error" message={error} />
      <p style={{ ...hintText, marginTop: 0 }}>
        Offers are written and answered outside the system. Record the offer once it has been made - with the letter
        as it was sent - and the candidate&apos;s answer, now or once you have it. The candidate is not contacted by the system.
      </p>
      <TextField label="Offer made on" type="date" required max={today()} value={offeredOn} onChange={(e) => setOfferedOn(e.target.value)} />
      <FilePick label="Offer letter as sent" required hint="PDF, Word, JPG or PNG, up to 10 MB." onPick={setLetter} />
      <TextField label="Start date (optional)" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
      <AnswerFields answer={answer} setAnswer={setAnswer} allowWaiting />
    </Modal>
  );
}

/** The candidate's answer to an offer recorded as made outside, once in. */
export function AnswerRecorder({ offer, onClose, onSaved }) {
  const reportError = useReportError();
  const [answer, setAnswer] = useState(blankAnswer('Accepted'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const save = async () => {
    setBusy(true); setError('');
    const form = new FormData();
    appendAnswer(form, answer);
    try {
      const res = await staffClient.patch(`/api/applications/offers/${offer.id}/answer`, form);
      onSaved?.(res.data);
      onClose();
    } catch (err) {
      setError(reportError(err, 'Could not record the answer'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Record the candidate's answer" onClose={onClose} footer={<>
      <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
      <Button onClick={save} loading={busy} loadingText="Recording..." disabled={!answer.answeredOn}>Record answer</Button>
    </>}>
      <Alert type="error" message={error} />
      <AnswerFields answer={answer} setAnswer={setAnswer} />
    </Modal>
  );
}
