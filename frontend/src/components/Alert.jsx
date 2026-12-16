import React, { useEffect, useRef } from 'react';

// An error is brought into view the moment it appears (UAT, 3 Dec 2026:
// errors shown at the top of a long page went unseen), and announced to
// screen readers. Other kinds stay where they are - a success or a standing
// warning scrolling the page would pull people away from their work.
export default function Alert({ type = 'info', message }) {
  const ref = useRef(null);
  const isError = type === 'error';

  useEffect(() => {
    if (!isError || !message || !ref.current) return;
    // jsdom (tests) and some older browsers have no scrollIntoView.
    if (typeof ref.current.scrollIntoView === 'function') {
      ref.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [isError, message]);

  if (!message) return null;
  const styles = {
    success: { background: '#eaf6ef', color: 'var(--color-accent)' },
    error: { background: '#fbeceb', color: 'var(--color-danger)' },
    info: { background: 'var(--color-primary-light)', color: 'var(--color-primary)' },
    warning: { background: 'var(--color-warning-light)', color: 'var(--color-warning)' }
  };
  return (
    <div
      ref={ref}
      role={isError ? 'alert' : undefined}
      style={{
        ...styles[type], padding: 'var(--spacing-sm) var(--spacing-md)',
        borderRadius: 'var(--radius)', marginBottom: 'var(--spacing-md)', fontSize: 14,
        scrollMarginTop: 72, scrollMarginBottom: 24
      }}
    >
      {message}
    </div>
  );
}
