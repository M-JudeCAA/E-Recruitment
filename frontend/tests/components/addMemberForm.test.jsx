import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../src/models/directorySearch', () => ({
  searchDirectory: vi.fn(async () => [{ name: 'Andrew Okello', email: 'andrew.okello@caa.co.ug', jobTitle: 'Senior HR Officer', entraObjectId: 'o1' }])
}));
// eslint-disable-next-line import/first
import { AddMemberForm } from '../../src/components/ShortlistCommittee';

// Adding a committee member (UAT, 3 Dec 2026): pick UCAA staff from the
// directory, or type in someone from outside UCAA with the reason.
describe('adding a committee member', () => {
  test('picking someone from the UCAA directory fills in their name and email', async () => {
    const user = userEvent.setup();
    const onAdd = vi.fn(async () => true);
    render(<AddMemberForm onAdd={onAdd} busy={false} internalDomains={['caa.co.ug']} />);
    await user.type(screen.getByRole('combobox'), 'andr');
    await user.click(await screen.findByRole('option', { name: /Andrew Okello/ }));
    expect(screen.getByRole('combobox')).toHaveValue('Andrew Okello');
    expect(screen.getByLabelText('Email')).toHaveValue('andrew.okello@caa.co.ug');
    expect(screen.getByLabelText('Email')).toBeDisabled();
    expect(screen.queryByLabelText(/outside UCAA is needed/)).toBeNull();
    await user.click(screen.getByRole('button', { name: /Add member/ }));
    expect(onAdd).toHaveBeenCalledWith({ name: 'Andrew Okello', email: 'andrew.okello@caa.co.ug', isChair: false, externalReason: undefined });
  });

  test('someone from outside UCAA is typed in, and needs the reason', async () => {
    const user = userEvent.setup();
    const onAdd = vi.fn(async () => true);
    render(<AddMemberForm onAdd={onAdd} busy={false} internalDomains={['caa.co.ug']} />);
    await user.type(screen.getByRole('combobox'), 'Jane Adviser');
    await user.type(screen.getByLabelText('Email'), 'jane@example.org');
    const reason = screen.getByLabelText(/outside UCAA is needed/);
    await user.type(reason, 'Specialist in aviation accounting');
    await user.click(screen.getByRole('button', { name: /Add member/ }));
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith({ name: 'Jane Adviser', email: 'jane@example.org', isChair: false, externalReason: 'Specialist in aviation accounting' }));
  });

  test('typing a different name after a pick lets the email be typed again', async () => {
    const user = userEvent.setup();
    render(<AddMemberForm onAdd={vi.fn()} busy={false} internalDomains={['caa.co.ug']} />);
    await user.type(screen.getByRole('combobox'), 'andr');
    await user.click(await screen.findByRole('option', { name: /Andrew Okello/ }));
    await user.type(screen.getByRole('combobox'), 'x');
    expect(screen.getByLabelText('Email')).toHaveValue('');
    expect(screen.getByLabelText('Email')).not.toBeDisabled();
  });
});
