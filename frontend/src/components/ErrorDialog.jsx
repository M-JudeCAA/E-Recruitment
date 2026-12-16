import React, { createContext, useCallback, useContext, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import Modal from './Modal';
import Button from './Button';
import { apiError, blockingError } from '../utils/apiErrors';

// A dialog for refusals that stop an action outright (utils/apiErrors.js
// BLOCKING_ERRORS) - shown where an inline message at the top of a page could
// go unseen. Mount <ErrorDialogProvider> once (main.jsx), then:
//
//   const reportError = useReportError();
//   catch (err) { setError(reportError(err, 'Could not approve')); }
//
// reportError shows the dialog and returns '' for a blocking refusal (so the
// inline message stays empty), else returns the message for the inline Alert.
// showError({ title, message, items, next }) opens the dialog directly.
const ErrorDialogContext = createContext(null);

export function ErrorDialogProvider({ children }) {
  const [shown, setShown] = useState(null);
  const showError = useCallback((error) => setShown(error), []);
  const close = () => setShown(null);

  return (
    <ErrorDialogContext.Provider value={showError}>
      {children}
      {shown && (
        <Modal
          title={<span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><AlertTriangle size={18} color="var(--color-danger)" /> {shown.title || 'That couldn\'t be done'}</span>}
          onClose={close}
          maxWidth={460}
          footer={<Button onClick={close} autoFocus>OK</Button>}
        >
          <div role="alert">
            <p style={{ margin: 0, color: 'var(--color-text)' }}>{shown.message}</p>
            {shown.items?.length > 0 && (
              <ul style={{ margin: '8px 0 0', paddingLeft: 20, fontSize: 14 }}>
                {shown.items.map((item) => <li key={item}>{item}</li>)}
              </ul>
            )}
            {shown.next && <p style={{ margin: '10px 0 0', fontSize: 13, color: 'var(--color-text-muted)' }}>{shown.next}</p>}
          </div>
        </Modal>
      )}
    </ErrorDialogContext.Provider>
  );
}

// Without a provider (a test rendering one component) blocking refusals fall
// back to the inline message, so nothing is lost.
export function useErrorDialog() {
  return useContext(ErrorDialogContext);
}

// For a page with its own way of wording errors: true when the refusal was
// shown in the dialog (the page then shows nothing inline).
export function useShowIfBlocking() {
  const showError = useErrorDialog();
  return useCallback((err) => {
    const blocking = showError ? blockingError(err) : null;
    if (blocking) showError(blocking);
    return Boolean(blocking);
  }, [showError]);
}

export function useReportError() {
  const showError = useErrorDialog();
  return useCallback((err, fallback) => {
    const blocking = showError ? blockingError(err) : null;
    if (blocking) { showError(blocking); return ''; }
    return apiError(err, fallback).message;
  }, [showError]);
}
