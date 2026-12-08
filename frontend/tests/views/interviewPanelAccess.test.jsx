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
import InterviewPanelAccess from '../../src/views/InterviewPanelAccess';
// eslint-disable-next-line import/first
import { renderAt } from '../helpers';

// An interview panelist's link (UAT, 8 Dec 2026): score any candidate on the
// list, marks private until the whole panel has scored them.

const SHEET = [{ id: 'k', label: 'Knowledge', maxMarks: 60 }, { id: 'c', label: 'Communication', maxMarks: 40 }];
const CTX = {
  name: 'Grace', isChair: false, isSecretary: false, vacancy: { jobRef: 'UCAA/ADV/EXT/001/2026', title: 'Accountant' },
  criteria: SHEET, competencyWeight: 30, passMark: 70, reviewGap: 15,
  panelists: [{ name: 'Grace' }, { name: 'Chair' }, { name: 'Third' }],
  candidates: [
    { roundId: 1, candidateName: 'Ann Strong', scheduledDate: new Date(Date.now() + 86400000).toISOString(), state: 'notStarted', scored: 0, panelDone: false },
    { roundId: 2, candidateName: 'Bob Weak', scheduledDate: null, state: 'submitted', myTotal: 70, scored: 3, panelDone: true, oral: 75 }
  ]
};
const detail = (overrides = {}) => ({
  roundId: 1, roundNumber: 1, scheduledDate: CTX.candidates[0].scheduledDate,
  candidate: { fullName: 'Ann Strong', candidateType: 'External', education: [], workExperience: [], certificates: [] },
  documents: [], criteria: SHEET, mine: null, editable: true, panelDone: false, waitingFor: ['Chair', 'Third'], panel: null, ...overrides
});

const renderPage = () => renderAt('/interview-panel/tok', <ConfirmProvider><InterviewPanelAccess /></ConfirmProvider>, { route: '/interview-panel/:token' });

beforeEach(() => {
  client.get.mockImplementation((url) => Promise.resolve({ data: /candidates\/\d+$/.test(url) ? detail() : CTX }));
  client.put.mockResolvedValue({ data: { saved: true } });
});

test('the link asks for the emailed code first', async () => {
  client.get.mockRejectedValueOnce({ response: { status: 401, data: { code: 'VERIFICATION_REQUIRED', method: 'code', name: 'Grace', email: 'g***@example.com', vacancy: CTX.vacancy } } });
  renderPage();
  expect(await screen.findByRole('button', { name: 'Email me a code' })).toBeInTheDocument();
  expect(screen.getByText('Interview panel')).toBeInTheDocument();
});

test('lists every candidate with where the panelist and the panel stand', async () => {
  renderPage();
  expect(await screen.findByText('Ann Strong')).toBeInTheDocument();
  expect(screen.getByText('0 of 3 scored')).toBeInTheDocument();
  expect(screen.getByText('Panel average 75')).toBeInTheDocument();
  expect(screen.getByText(/Submitted · 70/)).toBeInTheDocument();
});

test('a candidate booked for later can be scored now; the total adds up and marks are saved', async () => {
  const user = userEvent.setup();
  renderPage();
  await user.click(await screen.findByText('Ann Strong'));
  const knowledge = await screen.findByLabelText('Marks for Knowledge, out of 60');
  await user.type(knowledge, '50');
  await user.type(screen.getByLabelText('Marks for Communication, out of 40'), '30.5');
  expect(screen.getByText('Total: 80.5 / 100')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(client.put).toHaveBeenCalledWith('/api/interview-panel/tok/candidates/1/marks', expect.objectContaining({ marks: { k: 50, c: 30.5 } }));
});

test('submitting waits for every criterion; a mark above the maximum is flagged', async () => {
  const user = userEvent.setup();
  renderPage();
  await user.click(await screen.findByText('Ann Strong'));
  await user.type(await screen.findByLabelText('Marks for Communication, out of 40'), '45');
  expect(screen.getByText('0 to 40, in half marks')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Submit marks' })).toBeDisabled();
});

test('after submitting, the panel\'s marks show only once everyone has scored', async () => {
  const user = userEvent.setup();
  client.get.mockImplementation((url) => Promise.resolve({ data: /candidates\/\d+$/.test(url)
    ? detail({ mine: { marks: { k: 50, c: 30 }, total: 80, submitted: true, changes: [] }, editable: false })
    : CTX }));
  renderPage();
  await user.click(await screen.findByText('Ann Strong'));
  expect(await screen.findByText(/Still to score: Chair, Third/)).toBeInTheDocument();
  expect(screen.queryByText("The panel's marks")).not.toBeInTheDocument();
});
