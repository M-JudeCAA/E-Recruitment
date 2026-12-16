import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../src/models/directorySearch', () => ({ searchDirectory: vi.fn(async () => []) }));
vi.mock('../../src/models/staffApiClient', () => ({ default: { post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }));
vi.mock('../../src/models/panelClient', () => ({ default: { get: vi.fn(), post: vi.fn(), delete: vi.fn() }, COMMITTEE_SIGN_IN_EVENT: 'x' }));
vi.mock('../../src/models/AuthContext', () => ({ useAuth: () => ({ staff: { id: 50 } }) }));
/* eslint-disable import/first */
import staffClient from '../../src/models/staffApiClient';
import panelClient from '../../src/models/panelClient';
import SeatHandovers from '../../src/components/SeatHandovers';
import OwnHandover from '../../src/components/panel/OwnHandover';
/* eslint-enable import/first */

// Handing over a place on a committee, interview panel or a stage's
// assessors (17 Dec 2026): HR asks or approves, the member asks on their link.

const SEATS = [
  { id: 11, name: 'Ann Rater', isChair: false, isSecretary: false },
  { id: 12, name: 'Ben Chair', isChair: true, isSecretary: false }
];
const pending = (extra = {}) => ({
  id: 40, status: 'Pending', fromId: 11, fromName: 'Ann Rater', name: 'Cara New', email: 'cara@caa.co.ug', reason: 'Ann is on sick leave',
  requestedVia: 'Link', requestedById: null, createdAt: '2026-12-17T08:00:00Z', ...extra
});

beforeEach(() => vi.clearAllMocks());

describe('HR', () => {
  test('a Senior HR Officer sends a handover for approval', async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    staffClient.post.mockResolvedValue({ data: { message: 'The handover has been sent for approval.' } });
    render(<SeatHandovers kind="Shortlisting" seats={SEATS} staffRole="Senior_HR_Officer" internalDomains={['caa.co.ug']} open onChanged={onChanged} />);
    await user.click(screen.getByRole('button', { name: /Hand over a place/ }));
    expect(screen.queryByText(/Approve now/)).toBeNull();
    await user.selectOptions(screen.getByLabelText('Whose place'), '12');
    await user.type(screen.getByRole('combobox', { name: /Taking over/ }), 'Cara New');
    await user.type(screen.getByLabelText('Their email'), 'cara@caa.co.ug');
    await user.type(screen.getByLabelText('Why the place is handed over'), 'Ben is on leave');
    await user.click(screen.getByRole('button', { name: 'Send for approval' }));
    expect(staffClient.post).toHaveBeenCalledWith('/api/seat-handovers', {
      kind: 'Shortlisting', seatId: 12, name: 'Cara New', email: 'cara@caa.co.ug', reason: 'Ben is on leave', approveNow: false
    });
    expect(await screen.findByText('The handover has been sent for approval.')).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalled();
  });

  test('someone from outside UCAA needs the reason', async () => {
    const user = userEvent.setup();
    render(<SeatHandovers kind="Interview" seats={SEATS} staffRole="Principal_HR_Officer" internalDomains={['caa.co.ug']} open />);
    await user.click(screen.getByRole('button', { name: /Hand over a place/ }));
    await user.selectOptions(screen.getByLabelText('Whose place'), '11');
    await user.type(screen.getByRole('combobox', { name: /Taking over/ }), 'Cara New');
    await user.type(screen.getByLabelText('Their email'), 'cara@gmail.com');
    await user.type(screen.getByLabelText('Why the place is handed over'), 'Ann is on sick leave');
    expect(screen.getByRole('button', { name: 'Hand over now' })).toBeDisabled();
    await user.type(screen.getByLabelText('Why someone from outside UCAA'), 'An ICPAU examiner');
    expect(screen.getByRole('button', { name: 'Hand over now' })).toBeEnabled();
    expect(screen.getByLabelText('Their job title')).toBeInTheDocument();
  });

  test('a Principal HR Officer approves or refuses one someone else asked for', async () => {
    const user = userEvent.setup();
    staffClient.patch.mockResolvedValue({ data: { message: 'Cara New has taken over the place.' } });
    render(<SeatHandovers kind="Shortlisting" seats={SEATS} handovers={[pending()]} staffRole="Principal_HR_Officer" open />);
    expect(screen.getByText(/Asked by Ann Rater, on their link/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Approve/ }));
    expect(staffClient.patch).toHaveBeenCalledWith('/api/seat-handovers/40/approve');
    expect(await screen.findByText('Cara New has taken over the place.')).toBeInTheDocument();
  });

  test('whoever asked withdraws it, and is told someone else approves', async () => {
    render(<SeatHandovers kind="Shortlisting" seats={SEATS} handovers={[pending({ requestedVia: 'HR', requestedById: 50, requestedBy: 'Pat' })]} staffRole="Principal_HR_Officer" open />);
    expect(screen.queryByRole('button', { name: /Approve/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Withdraw/ })).toBeInTheDocument();
    expect(screen.getByText(/another Principal HR Officer or above approves it/)).toBeInTheDocument();
  });

  test('who handed over is listed with who took their place', () => {
    render(<SeatHandovers kind="Shortlisting" seats={[{ id: 13, name: 'Cara New' }]}
      former={[{ id: 11, name: 'Ann Rater', replacedById: 13, replacedAt: '2026-12-17T08:00:00Z' }]} staffRole="HR_Officer" open={false} />);
    expect(screen.getByText(/Ann Rater to Cara New on 17 Dec 2026/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Hand over a place/ })).toBeNull();
  });
});

describe('the member, on their link', () => {
  test('asks for someone to take their place, then can withdraw it', async () => {
    const user = userEvent.setup();
    panelClient.get.mockResolvedValue({ data: { handover: null } });
    panelClient.post.mockResolvedValue({ data: { handover: pending(), message: 'Sent to HR for approval.' } });
    panelClient.delete.mockResolvedValue({ data: { handover: null, message: 'Your request was withdrawn.' } });
    render(<OwnHandover apiBase="/api/stage-panel/t1" what="stage" />);
    await user.click(await screen.findByRole('button', { name: /Hand over my place/ }));
    await user.type(screen.getByLabelText('Who should take your place'), 'Cara New');
    await user.type(screen.getByLabelText('Their email'), 'cara@caa.co.ug');
    await user.type(screen.getByLabelText('Why you can\'t continue'), 'I am travelling');
    await user.click(screen.getByRole('button', { name: 'Send to HR' }));
    expect(panelClient.post).toHaveBeenCalledWith('/api/stage-panel/t1/handover', { name: 'Cara New', email: 'cara@caa.co.ug', reason: 'I am travelling' });
    expect(await screen.findByText(/HR is looking at it/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Withdraw my request/ }));
    await waitFor(() => expect(screen.getByText('Your request was withdrawn.')).toBeInTheDocument());
  });

  test('asks why when the person is from outside UCAA', async () => {
    const user = userEvent.setup();
    panelClient.get.mockResolvedValue({ data: { handover: null } });
    panelClient.post.mockRejectedValueOnce({ response: { data: { code: 'EXTERNAL_REASON_REQUIRED', error: 'This is not a UCAA address.' } } });
    render(<OwnHandover apiBase="/api/interview-panel/t1" withTitle />);
    await user.click(await screen.findByRole('button', { name: /Hand over my place/ }));
    await user.type(screen.getByLabelText('Who should take your place'), 'Cara New');
    await user.type(screen.getByLabelText('Their email'), 'cara@gmail.com');
    await user.type(screen.getByLabelText('Why you can\'t continue'), 'I am travelling');
    await user.click(screen.getByRole('button', { name: 'Send to HR' }));
    expect(await screen.findByLabelText('Why someone from outside UCAA')).toBeInTheDocument();
    expect(screen.getByLabelText('Their job title')).toBeInTheDocument();
  });
});
