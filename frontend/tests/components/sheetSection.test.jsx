import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import SheetSection from '../../src/components/SheetSection';

// The committee's assessment sheet and the panel's score sheet on HR's side
// (16 Dec 2026): the secretary prepares it on their link, so it is folded away
// below the members - HR opens it only to step in, or to read it.
describe('the folded sheet section', () => {
  test('a Senior HR Officer sees who prepares it and can open it to prepare it here', async () => {
    const user = userEvent.setup();
    render(<SheetSection noun="assessment sheet" who="committee" canTakeOver><p>the editor</p></SheetSection>);
    expect(screen.getByText(/committee's secretary \(the chair, if there is no secretary\) prepares and locks it/)).toBeInTheDocument();
    expect(screen.queryByText('the editor')).toBeNull();
    await user.click(screen.getByRole('button', { name: /Prepare it here instead/ }));
    expect(screen.getByText('the editor')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Hide the assessment sheet/ }));
    expect(screen.queryByText('the editor')).toBeNull();
  });

  test('anyone else, or once it is locked, can only show it', () => {
    const { rerender } = render(<SheetSection noun="score sheet" who="panel"><p>the editor</p></SheetSection>);
    expect(screen.getByRole('button', { name: /Show the score sheet/ })).toBeInTheDocument();
    expect(screen.queryByText(/a Senior HR Officer can prepare it here/)).toBeNull();
    rerender(<SheetSection noun="score sheet" who="panel" canTakeOver lockedAt="2026-12-16T06:00:00Z" lockedBy="Grace Namuli (secretary)"><p>the editor</p></SheetSection>);
    expect(screen.getByText(/Locked by Grace Namuli \(secretary\), 16 Dec 2026/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Show the score sheet/ })).toBeInTheDocument();
  });
});
