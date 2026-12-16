import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ExcoDecisionForm from '../../src/components/ExcoDecisionForm';

// EXCO's decision on a report, as HR records it (UAT, 8 Dec 2026).

const CANDIDATES = [
  { applicationId: 10, candidateName: 'Ann Strong' },
  { applicationId: 20, candidateName: 'Bob Weak' },
  { applicationId: 30, candidateName: 'Cara Mid' }
];
const pdf = () => new File(['%PDF-1.4'], 'EXCO minute.pdf', { type: 'application/pdf' });
const fields = (fd) => Object.fromEntries([...fd.entries()].filter(([k]) => k !== 'document'));

function renderForm(props = {}) {
  const onSubmit = vi.fn(async () => true);
  render(<ExcoDecisionForm report="Interview" candidates={CANDIDATES} allowReorder nextSteps={['ReopenPanel', 'EndRecruitment']} onSubmit={onSubmit} {...props} />);
  return onSubmit;
}

test('a rejection needs what happens next and EXCO’s reasons', async () => {
  const user = userEvent.setup();
  const onSubmit = renderForm();
  await user.upload(screen.getByLabelText("EXCO's signed minute"), pdf());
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
  await user.upload(screen.getByLabelText("EXCO's signed minute"), pdf());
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
