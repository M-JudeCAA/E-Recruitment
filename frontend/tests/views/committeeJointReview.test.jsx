import React from 'react';
import { screen, within } from '@testing-library/react';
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
import { renderAt } from '../helpers';

// The joint review in two phases (16 Dec 2026): a discussion in which the
// chair votes like any member and nobody rules, then the chair's rulings;
// "What needs you" and the tab counts say what is waiting.
const item = (extra = {}) => ({
  criterionId: 'e1', label: 'Degree in Engineering', myVote: 2, canRevise: true, history: [], withdrawn: [], decision: null, agreed: null,
  ratings: [{ name: 'Chair Person', value: 2 }, { name: 'Asha', value: 2 }, { name: 'Ben', value: 0, comment: 'No transcript' }],
  ...extra
});
const dispute = (items, extra = {}) => ({ applicationId: 100, candidateName: 'Candidate 100', role: 'chair', canRule: true, chairConflicted: false, actingChair: null, items, ...extra });

function ctx(extra = {}) {
  return {
    name: 'Chair Person', isChair: true, stage: 'Moderation', scoring: 2, submittedAt: new Date().toISOString(),
    vacancy: { jobRef: 'UCAA/ADV/EXT/001/2026', title: 'ICT Officer' }, criteria: [], applicants: [], rates: true,
    progress: [], close: { allowed: true, disputed: ['Candidate 100'] },
    disputes: [dispute([item()])],
    review: { phase: 'discussion', stillSplit: 1, canEndDiscussion: true, canReopenDiscussion: false, lastWithdrawal: null },
    pending: [
      { key: 'review', tab: 'disputes', text: 'Review 1 disputed item with the committee - change your vote, giving your reason, if the discussion has changed your mind, before the chair ends the discussion.' },
      { key: 'endDiscussion', tab: 'disputes', text: '1 item still split. When the committee has discussed them, end the discussion and rule on what is still split.' }
    ],
    ...extra
  };
}

const renderPage = () => renderAt('/shortlist-panel/tok', <ConfirmProvider><ShortlistPanelAccess /></ConfirmProvider>, { route: '/shortlist-panel/:token' });

describe('the chair at the joint review', () => {
  test('sees what needs them at the top, and the disputed items tab marked with its count', async () => {
    client.get.mockResolvedValue({ data: ctx() });
    renderPage();
    expect(await screen.findByText('What needs you (2)')).toBeInTheDocument();
    const tab = screen.getByRole('tab', { name: /Disputed items - needs you/ });
    expect(within(tab).getByText('1')).toBeInTheDocument();
  });

  test('in the discussion, changes their own vote - and no ruling buttons are shown', async () => {
    const user = userEvent.setup();
    client.get.mockResolvedValue({ data: ctx() });
    renderPage();
    await user.click(await screen.findByRole('tab', { name: /Disputed items/ }));
    expect(screen.getByText('1. Discussion - votes can change')).toBeInTheDocument();
    expect(screen.getByText(/Your own vote, as a member/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Record ruling/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Rule it met/ })).toBeNull();
    expect(screen.getByText('Still split')).toBeInTheDocument();
  });

  test('ends the discussion after confirming', async () => {
    const user = userEvent.setup();
    client.get.mockResolvedValue({ data: ctx() });
    client.post.mockResolvedValue({ data: {} });
    renderPage();
    await user.click(await screen.findByRole('tab', { name: /Disputed items/ }));
    await user.click(screen.getByRole('button', { name: /End the discussion and rule \(1 still split\)/ }));
    await user.click(await screen.findByRole('button', { name: 'End the discussion' }));
    expect(client.post).toHaveBeenCalledWith('/api/shortlist-panel/tok/rulings/start');
  });

  test('once the discussion has ended, rules - the vote can no longer be changed', async () => {
    const user = userEvent.setup();
    client.get.mockResolvedValue({ data: ctx({
      disputes: [dispute([item({ canRevise: false })])],
      review: { phase: 'rulings', stillSplit: 1, canEndDiscussion: false, canReopenDiscussion: true, rulingStartedBy: 'Chair Person', rulingStartedAt: '2026-12-16T07:00:00Z' },
      pending: [{ key: 'rule', tab: 'disputes', text: 'Rule on 1 item still split, giving the committee\'s reason.' }]
    }) });
    client.put.mockResolvedValue({ data: {} });
    renderPage();
    await user.click(await screen.findByRole('tab', { name: /Disputed items/ }));
    expect(screen.getByText('2. Chair\'s rulings - votes closed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Change my vote/ })).toBeNull();
    expect(screen.getByText('Your ruling, as chair')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Rule it met' }));
    await user.type(screen.getByLabelText(/The committee's reason/), 'Transcript confirms the degree');
    await user.click(screen.getByRole('button', { name: /Record ruling/ }));
    expect(client.put).toHaveBeenCalledWith('/api/shortlist-panel/tok/decisions', { applicationId: 100, criterionId: 'e1', outcome: 'Met', reason: 'Transcript confirms the degree' });
  });

  test('withdraws a ruling with a reason', async () => {
    const user = userEvent.setup();
    client.get.mockResolvedValue({ data: ctx({
      disputes: [dispute([item({ canRevise: false, decision: { outcome: 'Met', reason: 'Transcript', by: 'Chair Person' } })])],
      review: { phase: 'rulings', stillSplit: 0, canEndDiscussion: false, canReopenDiscussion: true },
      pending: []
    }) });
    client.post.mockResolvedValue({ data: {} });
    renderPage();
    await user.click(await screen.findByRole('tab', { name: /Disputed items/ }));
    await user.click(screen.getByRole('button', { name: 'Withdraw ruling' }));
    const confirmButton = screen.getAllByRole('button', { name: 'Withdraw ruling' }).at(-1);
    expect(confirmButton).toBeDisabled();
    await user.type(screen.getByLabelText(/Why you are withdrawing it/), 'Ruled on the wrong applicant');
    await user.click(confirmButton);
    expect(client.post).toHaveBeenCalledWith('/api/shortlist-panel/tok/decisions/withdraw', { applicationId: 100, criterionId: 'e1', reason: 'Ruled on the wrong applicant' });
  });
});

describe('a member at the joint review', () => {
  test('after the discussion sees that votes are closed and the chair is ruling, and that nothing waits for them', async () => {
    const user = userEvent.setup();
    client.get.mockResolvedValue({ data: ctx({
      name: 'Asha', isChair: false, close: undefined,
      disputes: [dispute([item({ canRevise: false })], { role: 'member', canRule: false })],
      review: { phase: 'rulings', stillSplit: 1, canEndDiscussion: false, canReopenDiscussion: false, rulingStartedBy: 'Chair Person' },
      pending: []
    }) });
    renderPage();
    expect(await screen.findByText(/Nothing is waiting for you right now/)).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: /Disputed items/ }));
    expect(screen.getByText(/Waiting for the chair's ruling/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /End the discussion/ })).toBeNull();
  });
});

describe('the wording follows the phase (clickthrough, 16 Dec 2026)', () => {
  test('during the discussion the close hint says members may still settle the split items', async () => {
    client.get.mockResolvedValue({ data: ctx() });
    renderPage();
    expect(await screen.findByText(/Still split: Candidate 100\. Members may settle them by changing their votes/)).toBeInTheDocument();
    expect(screen.queryByText(/The chair still has to/)).toBeNull();
  });

  test('in the rulings the close hint names what the chair still has to rule on', async () => {
    client.get.mockResolvedValue({ data: ctx({ review: { phase: 'rulings', stillSplit: 1, canEndDiscussion: false, canReopenDiscussion: true, lastWithdrawal: null } }) });
    renderPage();
    expect(await screen.findByText('The chair still has to rule on: Candidate 100.')).toBeInTheDocument();
  });

  test('once everything is settled the secretary is pointed at Close the exercise, and the review says so', async () => {
    const user = userEvent.setup();
    client.get.mockResolvedValue({ data: ctx({
      name: 'Sam Secretary', isChair: false, isSecretary: true, rates: false,
      close: { allowed: true, disputed: [] },
      disputes: [dispute([item({ canRevise: false, decision: { outcome: 'Met', reason: 'Related degree', by: 'Chair Person' } })], { role: 'member', canRule: false })],
      review: { phase: 'rulings', stillSplit: 0, canEndDiscussion: false, canReopenDiscussion: false, lastWithdrawal: null },
      pending: [{ key: 'close', tab: null, text: 'Every disputed item is settled - close the exercise.' }]
    }) });
    renderPage();
    expect(await screen.findByRole('button', { name: /Go to Close the exercise/ })).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: /Disputed items/ }));
    expect(screen.getByText(/Every disputed item is now settled\./)).toBeInTheDocument();
    expect(screen.queryByText(/The chair is ruling on the items still split/)).toBeNull();
  });
});
