import React from 'react';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../src/models/panelClient', () => ({
  default: { get: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn() },
  COMMITTEE_SIGN_IN_EVENT: 'erecruit:committee-sign-in'
}));
vi.mock('../../src/models/entraAuth', () => ({ signInWithMicrosoft: vi.fn(async () => 'id-token') }));
// eslint-disable-next-line import/first
import client from '../../src/models/panelClient';
// eslint-disable-next-line import/first
import { ConfirmProvider } from '../../src/components/ConfirmDialog';
// eslint-disable-next-line import/first
import ShortlistPanelAccess from '../../src/views/ShortlistPanelAccess';
// eslint-disable-next-line import/first
import StagePanelAccess from '../../src/views/StagePanelAccess';
// eslint-disable-next-line import/first
import { renderAt } from '../helpers';

// Once an exercise closes, a member's link opens only its report, for them
// to sign electronically (17 Dec 2026).
const report = (extra = {}) => ({
  id: 4, version: 1, title: 'Shortlisting report', frozenAt: '2026-12-16T09:00:00Z', hash: 'a'.repeat(64),
  signers: [{ key: 'committee:1', name: 'Chair Person', role: 'Chairperson', signedAt: null }, { key: 'committee:2', name: 'Asha', role: 'Member', signedAt: null }],
  signedCount: 0, complete: false, mySignedAt: null, html: '<h1>SHORTLISTING REPORT</h1><p>Awaiting signature</p>',
  ...extra
});
const signingView = (extra = {}) => ({ signingOnly: true, name: 'Chair Person', vacancy: { jobRef: 'UCAA/ADV/EXT/001/2026', title: 'ICT Officer' }, report: report(), ...extra });

beforeEach(() => { vi.clearAllMocks(); });

test('a closed exercise shows its report and the member signs it once', async () => {
  const user = userEvent.setup();
  client.get.mockResolvedValue({ data: signingView() });
  client.post.mockResolvedValue({ data: { message: 'Thank you - you have signed the report.', report: report({ signedCount: 1, mySignedAt: '2026-12-16T10:00:00Z', html: '<p>Signed electronically by Chair Person</p>' }) } });
  renderAt('/shortlist-panel/tok', <ConfirmProvider><ShortlistPanelAccess /></ConfirmProvider>, { route: '/shortlist-panel/:token' });

  expect(await screen.findByText(/Read the report below and sign it/)).toBeInTheDocument();
  expect(screen.getByText(/Signed by 0 of 2/)).toBeInTheDocument();
  const frame = screen.getByTitle('The report');
  expect(frame.getAttribute('sandbox')).toBe('');
  expect(frame.getAttribute('srcdoc')).toContain('SHORTLISTING REPORT');
  // Nothing of the rating screens.
  expect(screen.queryByRole('tab')).toBeNull();

  await user.click(screen.getByRole('button', { name: /Sign the report/ }));
  expect(client.post).toHaveBeenCalledWith('/api/shortlist-panel/tok/report/sign', {});
  expect(await screen.findByText('Thank you - you have signed the report.')).toBeInTheDocument();
  expect(screen.getByText(/Signed by 1 of 2 · you signed on/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Sign the report/ })).toBeNull();
  expect(screen.getByTitle('The report').getAttribute('srcdoc')).toContain('Signed electronically by Chair Person');
});

test('a member who has signed sees it signed, with no button', async () => {
  client.get.mockResolvedValue({ data: signingView({ name: 'Dr Mary', report: report({ title: 'Medical report', signedCount: 1, mySignedAt: '2026-12-16T10:00:00Z' }) }) });
  renderAt('/stage-panel/tok', <ConfirmProvider><StagePanelAccess /></ConfirmProvider>, { route: '/stage-panel/:token' });
  expect(await screen.findByText(/You have signed its report - thank you/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Sign the report/ })).toBeNull();
});

test('a refused signature is shown', async () => {
  const user = userEvent.setup();
  client.get.mockResolvedValue({ data: signingView() });
  client.post.mockRejectedValue({ response: { data: { error: 'You are not asked to sign this report' } } });
  renderAt('/shortlist-panel/tok', <ConfirmProvider><ShortlistPanelAccess /></ConfirmProvider>, { route: '/shortlist-panel/:token' });
  await user.click(await screen.findByRole('button', { name: /Sign the report/ }));
  expect(await screen.findByText('You are not asked to sign this report')).toBeInTheDocument();
});
