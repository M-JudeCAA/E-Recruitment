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
  stage: 'Scoring', criteria: SHEET, competencyWeight: 30, passMark: 70, scores: true, canClose: false, closeProblems: null,
  panelists: [{ name: 'Grace' }, { name: 'Chair' }, { name: 'Third' }],
  candidates: [
    { roundId: 1, candidateName: 'Ann Strong', scheduledDate: new Date(Date.now() + 86400000).toISOString(), state: 'notStarted', scored: 0, scorers: 3, panelDone: false },
    { roundId: 2, candidateName: 'Bob Weak', scheduledDate: null, state: 'submitted', myTotal: 70, scored: 3, scorers: 3, panelDone: true, oral: 75 }
  ]
};
const detail = (overrides = {}) => ({
  roundId: 1, roundNumber: 1, scheduledDate: CTX.candidates[0].scheduledDate,
  candidate: { fullName: 'Ann Strong', candidateType: 'External', education: [], workExperience: [], certificates: [] },
  documents: [], criteria: SHEET, mine: null, scores: true, editable: true, canRevise: false, panelDone: false, waitingFor: ['Chair', 'Third'], panel: null, ...overrides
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

// UAT, 14 Dec 2026: no review of far-apart totals; a panelist changes their
// own submitted marks, with a reason, until the panel closes; the secretary
// doesn't score; the secretary locks the sheet and the chair opens scoring.

test('a panelist can change their submitted marks before everyone has scored, giving a reason', async () => {
  const user = userEvent.setup();
  client.get.mockImplementation((url) => Promise.resolve({ data: /candidates\/\d+$/.test(url)
    ? detail({ mine: { marks: { k: 50, c: 30 }, total: 80, submitted: true, changes: [] }, editable: false, canRevise: true })
    : CTX }));
  renderPage();
  await user.click(await screen.findByText('Ann Strong'));
  await user.click(await screen.findByRole('button', { name: 'Change my marks' }));
  const reason = screen.getByLabelText(/Why you are changing your marks/);
  await user.type(reason, 'Too short');
  expect(screen.getAllByRole('button', { name: 'Change my marks' }).at(-1)).toBeDisabled();
  await user.type(reason, ' - misread the answer');
  await user.click(screen.getAllByRole('button', { name: 'Change my marks' }).at(-1));
  expect(client.put).toHaveBeenCalledWith('/api/interview-panel/tok/candidates/1/revise', { marks: { k: 50, c: 30 }, reason: 'Too short - misread the answer' });
  expect(screen.queryByText(/Confirm the result/)).not.toBeInTheDocument();
});

test('the secretary sees the results without a score sheet of their own, and can close the panel', async () => {
  const user = userEvent.setup();
  client.get.mockImplementation((url) => Promise.resolve({ data: /candidates\/\d+$/.test(url)
    ? detail({ scores: false, editable: false, panelDone: true, waitingFor: [], panel: { scores: [{ name: 'Chair', total: 75, marks: { k: 45, c: 30 }, changes: [] }], oral: 75, final: 75, canRevise: false } })
    : { ...CTX, isSecretary: true, scores: false, canClose: true, closeProblems: { notScored: [], tooFew: [], competency: [], drafts: [] } } }));
  client.post.mockResolvedValue({ data: { message: 'The interview panel is closed. Thank you.' } });
  renderPage();
  expect(await screen.findByText(/The secretary doesn't score/)).toBeInTheDocument();
  await user.click(screen.getByText('Ann Strong'));
  expect(await screen.findByText("The panel's marks")).toBeInTheDocument();
  expect(screen.queryByText('Your marks')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: /All candidates/ }));
  await user.click(await screen.findByRole('button', { name: 'Close the panel' }));
  // The confirm dialog's own button.
  await user.click(screen.getAllByRole('button', { name: 'Close the panel' }).at(-1));
  expect(client.post).toHaveBeenCalledWith('/api/interview-panel/tok/close');
  expect(await screen.findByText(/The interview panel is closed/)).toBeInTheDocument();
});

test('the chair can\'t close while a candidate is still to be scored', async () => {
  client.get.mockResolvedValue({ data: { ...CTX, isChair: true, canClose: true, closeProblems: { notScored: ['Ann Strong'], tooFew: [], competency: [], drafts: [] } } });
  renderPage();
  expect(await screen.findByText('Not scored yet: Ann Strong.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Close the panel' })).toBeDisabled();
});

test('before scoring, the secretary locks the score sheet and the chair opens scoring', async () => {
  const user = userEvent.setup();
  const setup = (over) => ({ ...CTX, stage: 'Setup', candidates: [], setup: { sheetLockedAt: null, sheetLockedBy: null, canEditSheet: false, canOpen: false, openProblems: [], ...over } });
  client.get.mockResolvedValue({ data: { ...setup({ canEditSheet: true, openProblems: ['Lock the score sheet first.'] }), isSecretary: true, scores: false } });
  client.post.mockResolvedValue({ data: { ...setup({ canEditSheet: true, sheetLockedAt: new Date().toISOString(), sheetLockedBy: 'Grace (secretary)' }), isSecretary: true } });
  renderPage();
  await user.click(await screen.findByRole('button', { name: /Lock the score sheet/ }));
  expect(client.post).toHaveBeenCalledWith('/api/interview-panel/tok/sheet/lock');
  expect(await screen.findByText(/locked by Grace \(secretary\)/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Open scoring' })).not.toBeInTheDocument();
});

test('the chair can\'t open scoring until the secretary has locked the sheet', async () => {
  client.get.mockResolvedValue({ data: { ...CTX, isChair: true, stage: 'Setup', candidates: [], setup: { sheetLockedAt: null, canEditSheet: false, canOpen: true, openProblems: ['The secretary has not locked the score sheet yet.'] } } });
  renderPage();
  expect(await screen.findByRole('button', { name: 'Open scoring' })).toBeDisabled();
  expect(screen.getByText('The secretary has not locked the score sheet yet.')).toBeInTheDocument();
});
