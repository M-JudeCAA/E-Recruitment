import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ExcoDecisionForm, { ExcoDecisionHistory } from '../../src/components/ExcoDecisionForm';
import staffClient from '../../src/models/staffApiClient';

vi.mock('../../src/models/staffApiClient', () => ({ default: { post: vi.fn() } }));

// EXCO's decision on a report, as HR records it (UAT, 8 Dec 2026), with the
// final report HR sent to EXCO and, optionally, EXCO's minute (17 Dec 2026).

const CANDIDATES = [
  { applicationId: 10, candidateName: 'Ann Strong' },
  { applicationId: 20, candidateName: 'Bob Weak' },
  { applicationId: 30, candidateName: 'Cara Mid' }
];
const pdf = () => new File(['%PDF-1.4'], 'EXCO minute.pdf', { type: 'application/pdf' });
const fields = (fd) => Object.fromEntries([...fd.entries()].filter(([k]) => !['report', 'minute'].includes(k)));

function renderForm(props = {}) {
  const onSubmit = vi.fn(async () => true);
  render(<ExcoDecisionForm report="Interview" candidates={CANDIDATES} allowReorder nextSteps={['ReopenPanel', 'EndRecruitment']} onSubmit={onSubmit} {...props} />);
  return onSubmit;
}

test('a rejection needs what happens next and EXCO’s reasons', async () => {
  const user = userEvent.setup();
  const onSubmit = renderForm();
  await user.upload(screen.getByLabelText('Final report'), pdf());
  await user.click(screen.getByRole('radio', { name: 'Rejected' }));
  expect(screen.getByText('Choose what happens next.')).toBeInTheDocument();
  await user.click(screen.getByRole('radio', { name: /Reopen the interview panel/ }));
  expect(screen.getByRole('button', { name: /Record EXCO/ })).toBeDisabled();
  await user.type(screen.getByLabelText(/EXCO's reasons/), 'Review the communication marks');
  await user.click(screen.getByRole('button', { name: /Record EXCO/ }));
  expect(fields(onSubmit.mock.calls[0][0])).toEqual({
    decision: 'Rejected', excoReference: '', comments: 'Review the communication marks', nextStep: 'ReopenPanel'
  });
});

test('a changed order needs EXCO’s reason, and goes with the struck-off candidates', async () => {
  const user = userEvent.setup();
  const onSubmit = renderForm();
  await user.upload(screen.getByLabelText('Final report'), pdf());
  await user.click(screen.getByRole('radio', { name: 'Approved with changes' }));
  await user.click(screen.getByLabelText('Struck off: Cara Mid'));
  await user.click(screen.getByRole('button', { name: 'Move Bob Weak up' }));
  expect(screen.getByText(/reason for changing the order \(10 characters or more\)/)).toBeInTheDocument();
  await user.type(screen.getByLabelText(/reason for changing the order of appointment/), 'Bob holds the licence the post needs');
  await user.click(screen.getByRole('button', { name: /Record EXCO/ }));
  expect(fields(onSubmit.mock.calls[0][0])).toEqual(expect.objectContaining({
    decision: 'ApprovedWithChanges', struckOff: '[30]', order: '[20,10]', reorderReason: 'Bob holds the licence the post needs'
  }));
});

test('the shortlisting report has strike-off but no reordering', async () => {
  const user = userEvent.setup();
  renderForm({ report: 'Shortlisting', allowReorder: false, nextSteps: ['ReviseShortlist', 'EndRecruitment'] });
  await user.click(screen.getByRole('radio', { name: 'Approved with changes' }));
  expect(screen.getByLabelText('Struck off: Ann Strong')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Move .* up/ })).toBeNull();
  await user.click(screen.getByRole('radio', { name: 'Rejected' }));
  expect(screen.getByRole('radio', { name: /Back to HR - propose a new interview shortlist/ })).toBeInTheDocument();
});

test('the final report is required, the minute optional - sent as report and minute', async () => {
  const user = userEvent.setup();
  const onSubmit = renderForm();
  expect(screen.getByText('Attach the final report HR sent to EXCO.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Record EXCO/ })).toBeDisabled();
  await user.upload(screen.getByLabelText('Final report'), new File(['%PDF'], 'Final report.pdf', { type: 'application/pdf' }));
  await user.click(screen.getByRole('button', { name: /Record EXCO/ }));
  let body = onSubmit.mock.calls[0][0];
  expect(body.get('report').name).toBe('Final report.pdf');
  expect(body.get('minute')).toBeNull();
  expect(body.get('document')).toBeNull();

  await user.upload(screen.getByLabelText('Final report'), new File(['%PDF'], 'Final report.pdf', { type: 'application/pdf' }));
  await user.upload(screen.getByLabelText('EXCO minute'), new File(['%PDF'], 'Minute 12.pdf', { type: 'application/pdf' }));
  await user.click(screen.getByRole('button', { name: /Record EXCO/ }));
  body = onSubmit.mock.calls[1][0];
  expect(body.get('minute').name).toBe('Minute 12.pdf');
});

test('ending the recruitment needs the minute at once', async () => {
  const user = userEvent.setup();
  renderForm();
  await user.upload(screen.getByLabelText('Final report'), pdf());
  await user.click(screen.getByRole('radio', { name: 'Rejected' }));
  await user.click(screen.getByRole('radio', { name: /End the recruitment/ }));
  expect(screen.getByText(/Attach EXCO’s minute - ending the recruitment closes the vacancy/)).toBeInTheDocument();
  expect(screen.getByText('(required to end the recruitment)')).toBeInTheDocument();
  await user.upload(screen.getByLabelText('EXCO minute'), pdf());
  expect(screen.queryByText(/Attach EXCO’s minute - ending/)).toBeNull();
});

test('a decision recorded without the minute offers to attach it', async () => {
  const user = userEvent.setup();
  staffClient.post.mockResolvedValue({ data: {} });
  const onChanged = vi.fn();
  render(<ExcoDecisionHistory onChanged={onChanged} decisions={[
    { id: 7, vacancyId: 3, decision: 'Approved', reportUrl: '/api/files/r.pdf', reportName: 'Final report.pdf', documentUrl: null, recordedAt: '2026-12-16T08:00:00Z' },
    { id: 6, vacancyId: 3, decision: 'Approved', reportUrl: '/api/files/r0.pdf', reportName: 'Earlier.pdf', documentUrl: '/api/files/m.pdf', documentName: 'Minute.pdf', recordedAt: '2026-12-10T08:00:00Z' }
  ]} />);
  expect(screen.getAllByText('Final report')).toHaveLength(2);
  expect(screen.getByText('EXCO minute')).toBeInTheDocument();
  expect(screen.getByText(/minute is not attached yet - the vacancy can.t be closed/)).toBeInTheDocument();
  await user.upload(screen.getByLabelText("Attach EXCO's minute"), pdf());
  expect(staffClient.post).toHaveBeenCalledWith('/api/vacancies/3/exco-decisions/7/minute', expect.any(FormData));
  expect(staffClient.post.mock.calls[0][1].get('minute').name).toBe('EXCO minute.pdf');
  expect(onChanged).toHaveBeenCalled();
});
