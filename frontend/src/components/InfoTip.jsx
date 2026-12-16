import React, { useEffect, useId, useRef, useState } from 'react';
import { Info } from 'lucide-react';

// A small (i) beside a field or column heading that explains it in a few
// sentences (UAT, 14 Dec 2026 - first for the assessment sheet's weights).
// Opens on hover, on keyboard focus and on a tap (phones), closes on
// leaving, on Escape and on a tap elsewhere. `label` names what it explains
// for screen readers ("About weights"); `align` keeps the bubble on screen
// when the (i) sits near the right edge. Use it instead of a title=""
// attribute wherever the explanation is longer than a few words.
export default function InfoTip({ label, children, align = 'left', size = 14 }) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const id = useId();
  const box = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') { setOpen(false); setPinned(false); } };
    const onDown = (e) => { if (box.current && !box.current.contains(e.target)) { setOpen(false); setPinned(false); } };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
    };
  }, [open]);

  return (
    <span ref={box} className="info-tip" onMouseEnter={() => setOpen(true)} onMouseLeave={() => { if (!pinned) setOpen(false); }}>
      <button type="button" className="info-tip-button" aria-label={label} aria-expanded={open} aria-describedby={open ? id : undefined}
        onFocus={() => setOpen(true)} onBlur={() => { if (!pinned) setOpen(false); }}
        onClick={() => { setPinned(!pinned); setOpen(!pinned); }}>
        <Info size={size} aria-hidden="true" />
      </button>
      {open && <span role="tooltip" id={id} className={`info-tip-bubble info-tip-${align}`}>{children}</span>}
    </span>
  );
}
