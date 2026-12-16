import React, { useCallback, useEffect, useState } from 'react';
import { Mail } from 'lucide-react';
import staffClient from '../../models/staffApiClient';
import Button from '../Button';
import Alert from '../Alert';
import { useConfirm } from '../ConfirmDialog';
import { useReportError } from '../ErrorDialog';
import { useLiveRefresh } from '../../models/dashboardSocket';
import { Panel, rankOf, ROLE_RANK } from './ui';

// Thank-yous waiting to be sent (UAT, 14 Dec 2026; backend heldRegretService):
// an applicant rejected during the selection - by the committee, EXCO, the
// interview pass mark or HR - is told only once the job is closed: when the
// vacancy is filled, or closed or ended with nothing left in progress. A
// Principal HR Officer can send them sooner here, say for a vacancy left
// closed with no one appointed. Shown only while there are some.
export default function HeldRegrets({ vacancy, staffRole, onChanged }) {
  const confirm = useConfirm();
  const reportError = useReportError();
  const [held, setHeld] = useState(0);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => staffClient.get(`/api/vacancies/${vacancy.id}/held-regrets`)
    .then((res) => setHeld(res.data.held || 0))
    .catch(() => setHeld(0)), [vacancy.id]);
  useEffect(() => { load(); }, [load, vacancy.status]);
  useLiveRefresh(load);

  if (!held && !message) return null;
  const canSend = rankOf(staffRole) >= ROLE_RANK.Principal_HR_Officer;
  const send = async () => {
    if (!(await confirm(`Send the ${held} thank-you email${held === 1 ? '' : 's'} now? Each applicant is told only that their application was not successful.`,
      { title: 'Send thank-yous', confirmLabel: 'Send now' }))) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const res = await staffClient.post(`/api/vacancies/${vacancy.id}/held-regrets`);
      setHeld(res.data.held || 0);
      setMessage(`${res.data.sent} applicant${res.data.sent === 1 ? ' was' : 's were'} thanked.`);
      onChanged?.();
    } catch (err) {
      setError(reportError(err, 'Could not send the thank-yous'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel title="Thank-yous waiting" note="Unsuccessful applicants are told once the vacancy is filled or closed.">
      <Alert type="error" message={error} />
      <Alert type="success" message={message} />
      {held > 0 && (
        <>
          <p style={{ margin: '0 0 8px', fontSize: 14 }}>
            {held} applicant{held === 1 ? ' has' : 's have'} been taken out of the running and will be thanked - told only that the application was
            not successful - when the vacancy is filled, or closed with nobody left in progress.
          </p>
          {canSend && <Button variant="secondary" onClick={send} loading={busy}><Mail size={14} /> Send them now</Button>}
        </>
      )}
    </Panel>
  );
}
