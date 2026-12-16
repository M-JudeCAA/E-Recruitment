import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Lock, PenLine } from 'lucide-react';
import Button from './Button';
import { hintText } from './interviews/formStyles';
import { showDateTime } from '../utils/dates';

// The assessment (committee) or score (interview panel) sheet on HR's side,
// folded away (16 Dec 2026). Since 14 Dec 2026 the sheet is the committee's or
// panel's own work - the secretary (the chair when there is none) prepares and
// locks it on their link once the DHRA has approved them - so HR's setup
// starts with the members and the DHRA's approval, and the sheet sits below,
// shown only when asked for: "Prepare it here instead" for HR to step in when
// the committee can't (canTakeOver), otherwise "Show the sheet" to read it.
// children: the editor and its lock (SheetLock), rendered only when open.
export default function SheetSection({ noun = 'sheet', who = 'committee', lockedAt, lockedBy, canTakeOver, children }) {
  const [open, setOpen] = useState(false);
  const box = {
    display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: '10px 12px', marginBottom: open ? 12 : 16,
    borderRadius: 'var(--radius-sm)', border: '1px solid var(--color-border)', fontSize: 14
  };
  const Noun = noun.charAt(0).toUpperCase() + noun.slice(1);
  const label = open ? `Hide the ${noun}` : (canTakeOver && !lockedAt ? 'Prepare it here instead' : `Show the ${noun}`);
  return (
    <>
      <div style={box}>
        {lockedAt ? <Lock size={16} color="var(--color-accent)" /> : <PenLine size={16} color="var(--color-text-muted)" />}
        <span style={{ flex: 1, minWidth: 220 }}>
          <strong>{Noun}</strong>
          <span style={{ ...hintText, display: 'block' }}>
            {lockedAt
              ? `Locked${lockedBy ? ` by ${lockedBy}` : ''}, ${showDateTime(lockedAt)}.`
              : `The ${who}'s secretary (the chair, if there is no secretary) prepares and locks it on their link once the DHRA has approved the ${who}.${canTakeOver ? ' If they can\'t, a Senior HR Officer can prepare it here.' : ''}`}
          </span>
        </span>
        <Button type="button" variant={canTakeOver && !lockedAt && !open ? 'secondary' : 'ghost'} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />} {label}
        </Button>
      </div>
      {open && <div style={{ marginBottom: 16 }}>{children}</div>}
    </>
  );
}
