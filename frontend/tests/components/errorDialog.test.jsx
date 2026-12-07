import React, { useState } from 'react';
import { describe, expect, test, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ErrorDialogProvider, useReportError } from '../../src/components/ErrorDialog';
import Alert from '../../src/components/Alert';

function Approver({ err }) {
  const reportError = useReportError();
  const [error, setError] = useState('');
  return (
    <>
      <Alert type="error" message={error} />
      <button type="button" onClick={() => setError(reportError(err, 'Could not approve'))}>Approve</button>
    </>
  );
}

const refused = (data) => ({ response: { data } });

describe('the error dialog', () => {
  test('a self-approval opens the dialog, saying why and what next, and nothing inline', () => {
    render(<ErrorDialogProvider><Approver err={refused({ error: 'You submitted this nomination - another Director must decide it', code: 'SELF_APPROVAL' })} /></ErrorDialogProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Someone else must approve this');
    expect(screen.getByRole('dialog')).toHaveTextContent('You submitted this nomination');
    expect(screen.queryAllByRole('alert').filter((n) => !screen.getByRole('dialog').contains(n))).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('any other error stays inline, announced and brought into view', () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    render(<ErrorDialogProvider><Approver err={refused({ error: 'Enter a reason' })} /></ErrorDialogProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a reason');
    expect(scroll).toHaveBeenCalled();
    delete Element.prototype.scrollIntoView;
  });

  test('without the provider a blocking refusal falls back to the inline message', () => {
    render(<Approver err={refused({ error: 'You submitted this', code: 'SELF_APPROVAL' })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(screen.getByRole('alert')).toHaveTextContent('You submitted this');
  });
});
