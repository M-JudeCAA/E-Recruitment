import React from 'react';
import { Lock, Unlock } from 'lucide-react';
import Button from './Button';
import { hintText } from './interviews/formStyles';
import { showDateTime } from '../utils/dates';

// The assessment or score sheet's lock (UAT, 14 Dec 2026): the secretary
// prepares the sheet and locks it before rating or scoring opens - from
// their link, or HR from the vacancy page. Opening needs it locked; to change
// it again it is unlocked first. onLock / onUnlock are left out for whoever
// may not change the lock.
export default function SheetLock({ lockedAt, lockedBy, noun = 'sheet', busy, onLock, onUnlock }) {
  const box = {
    display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: '8px 12px', marginBottom: 16,
    borderRadius: 'var(--radius-sm)', background: 'var(--color-bg-subtle)', fontSize: 14
  };
  if (lockedAt) {
    return (
      <div style={box} role="status">
        <Lock size={16} color="var(--color-accent)" />
        <span style={{ flex: 1 }}>
          The {noun} is locked{lockedBy ? ` by ${lockedBy}` : ''}, {showDateTime(lockedAt)}.
        </span>
        {onUnlock && <Button variant="ghost" onClick={onUnlock} loading={busy}><Unlock size={14} /> Unlock to change it</Button>}
      </div>
    );
  }
  return (
    <div style={box} role="status">
      <Unlock size={16} color="var(--color-text-muted)" />
      <span style={{ flex: 1 }}>
        The {noun} is not locked yet.
        <span style={{ ...hintText, display: 'block' }}>
          {onLock ? 'Lock it when it is ready - the exercise can\'t open until it is locked.' : 'The secretary locks it when it is ready; the exercise can\'t open until then.'}
        </span>
      </span>
      {onLock && <Button variant="secondary" onClick={onLock} loading={busy}><Lock size={14} /> Lock the {noun}</Button>}
    </div>
  );
}
