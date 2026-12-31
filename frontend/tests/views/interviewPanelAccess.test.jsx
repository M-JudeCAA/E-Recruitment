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

// An interview panelist's link (UAT, 8 Dec 2026). Since 31 Dec 2026
// panelists score on paper: the secretary enters their marks from the signed
// sheets, and each panelist confirms the marks entered for them.

const SHEET = [{ id: 'k', label: 'Knowledge', maxMarks: 60 }, { id: 'c', label: 'Communication', maxMarks: 40 }];
const CTX = {
  name: 'Grace', isChair: false, isSecretary: false, vacancy: { jobRef: 'UCAA/ADV/EXT/001/2026', title: 'Accountant' },
  stage: 'Scoring', criteria: SHEET, competencyWeight: 30, passMark: 70, scores: true, entersMarks: false, canClose: false, closeProblems: null,
  myMarks: { entered: 1, confirmedAt: null, query: null },
  panelists: [{ name: 'Grace' }, { name: 'Chair' }, { name: 'Third' }],
  candidates: [
    { roundId: 1, candidateName: 'Ann Strong', scheduledDate: new Date(Date.now() + 86400000).toISOString(), state: 'notStarted', scored: 0, scorers: 3, panelDone: false },
    { roundId: 2, candidateName: 'Bob Weak', scheduledDate: null, state: 'submitted', myTotal: 70, scored: 3, scorers: 3, panelDone: true, oral: 75 }
  ]
};
const detail = (overrides = {}) => ({
  roundId: 1, roundNumber: 1, scheduledDate: CTX.candidates[0].scheduledDate,
  candidate: { fullName: 'Ann Strong', candidateType: 'External', education: [], workExperience: [], certificates: [] },
  documents: [], criteria: SHEET, mine: null, scores: true, editable: false, canRevise: false, entry: null, panelDone: false, waitingFor: ['Chair', 'Third'], panel: null, ...overrides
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

const SECRETARY = {
  ...CTX, name: 'Sam', isSecretary: true, scores: false, entersMarks: true, canClose: true, myMarks: { entered: 0 },
  panelists: [{ name: 'Grace', marksConfirmedAt: null, marksQuery: 'Knowledge should be 52' }, { name: 'Chair', marksConfirmedAt: new Date().toISOString() }, { name: 'Sam', isSecretary: true }],
  candidates: CTX.candidates.map((c) => ({ ...c, entered: c.roundId === 2 ? 3 : 1 })),
  closeProblems: { notScored: [], tooFew: [], assessments: [], drafts: [], unconfirmed: ['Third'], queried: ['Grace: "Knowledge should be 52"'] }
};
const ENTRY = {
  panelists: [
    { panelistId: 11, name: 'Grace', state: 'submitted', marks: { k: 50, c: 30 }, total: 80, enteredBy: 'Sam (secretary)' },
    { panelistId: 12, name: 'Chair', state: 'notStarted', marks: {}, total: null }
  ],
  scoreSheetName: null, scoreSheetUrl: null
};

test('lists every candidate with where the panelist and the panel stand', async () => {
  renderPage();
  expect(await screen.findByText('Ann Strong')).toBeInTheDocument();
  expect(screen.getByText('0 of 3 scored')).toBeInTheDocument();
  expect(screen.getByText('Panel average 75')).toBeInTheDocument();
  expect(screen.getByText(/Entered · 70/)).toBeInTheDocument();
});

test('a panelist sees the marks entered for them, read only - no way to score on the link', async () => {
  const user = userEvent.setup();
  client.get.mockImplementation((url) => Promise.resolve({ data: /candidates\/\d+$/.test(url)
    ? detail({ mine: { marks: { k: 50, c: 30 }, total: 80, submitted: true, changes: [] } })
    : CTX }));
  renderPage();
  await user.click(await screen.findByText('Ann Strong'));
  expect(await screen.findByLabelText('Marks for Knowledge, out of 60')).toBeDisabled();
  expect(screen.getByText('Total: 80 / 100')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Submit marks' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  expect(await screen.findByText(/Still to come: Chair, Third/)).toBeInTheDocument();
});

test('a panelist confirms their marks, or says what is wrong', async () => {
  const user = userEvent.setup();
  client.post.mockResolvedValue({ data: { ...CTX, myMarks: { entered: 1, confirmedAt: new Date().toISOString() } } });
  renderPage();
  await user.click(await screen.findByRole('button', { name: 'Something is wrong' }));
  const reason = screen.getByLabelText(/What is wrong/);
  await user.type(reason, 'Too short');
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  await user.type(reason, ' - knowledge was 52');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  expect(client.post).toHaveBeenCalledWith('/api/interview-panel/tok/marks/query', { reason: 'Too short - knowledge was 52' });
  expect(await screen.findByText(/You confirmed your marks/)).toBeInTheDocument();
});

test('the secretary enters a panelist\'s marks, attaching the signed sheets the first time', async () => {
  const user = userEvent.setup();
  client.get.mockImplementation((url) => Promise.resolve({ data: /candidates\/\d+$/.test(url) ? detail({ scores: false, entry: ENTRY }) : SECRETARY }));
  renderPage();
  expect(await screen.findByText('1 of 3 entered')).toBeInTheDocument();
  expect(screen.getByText(/says something is wrong - "Knowledge should be 52"/)).toBeInTheDocument();
  await user.click(screen.getByText('Ann Strong'));
  await user.click(await screen.findByRole('button', { name: "Enter Chair's marks for Ann Strong" }));
  await user.type(screen.getByLabelText("Chair's marks for Knowledge, Ann Strong"), '45');
  await user.type(screen.getByLabelText("Chair's marks for Communication, Ann Strong"), '30');
  expect(screen.getByText('Total: 75 / 100')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled(); // no sheets yet
  await user.upload(screen.getByLabelText("Panelists' signed score sheets for Ann Strong"), new File(['%PDF'], 'sheets.pdf', { type: 'application/pdf' }));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const [url, body] = client.put.mock.calls.at(-1);
  expect(url).toBe('/api/interview-panel/tok/candidates/1/panelists/12/marks');
  expect(JSON.parse(body.get('marks'))).toEqual({ k: 45, c: 30 });
  expect(body.get('sheet').name).toBe('sheets.pdf');
});

test('changing marks already entered asks for the reason', async () => {
  const user = userEvent.setup();
  client.get.mockImplementation((url) => Promise.resolve({ data: /candidates\/\d+$/.test(url) ? detail({ scores: false, entry: { ...ENTRY, scoreSheetName: 'sheets.pdf' } }) : SECRETARY }));
  renderPage();
  await user.click(await screen.findByText('Ann Strong'));
  await user.click(await screen.findByRole('button', { name: "Change Grace's marks for Ann Strong" }));
  const knowledge = screen.getByLabelText("Grace's marks for Knowledge, Ann Strong");
  await user.clear(knowledge);
  await user.type(knowledge, '52');
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  await user.type(screen.getByLabelText("Why Grace's marks are being changed"), 'Misread the sheet');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const [, body] = client.put.mock.calls.at(-1);
  expect(body.get('reason')).toBe('Misread the sheet');
  expect(body.get('sheet')).toBeNull();
});

test('the secretary can\'t close until every panelist has confirmed', async () => {
  client.get.mockResolvedValue({ data: SECRETARY });
  renderPage();
  expect(await screen.findByText('Still to confirm the marks entered for them: Third.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Close the panel' })).toBeDisabled();
});

test('the secretary sees the results without marks of their own, and can close the panel', async () => {
  const user = userEvent.setup();
  client.get.mockImplementation((url) => Promise.resolve({ data: /candidates\/\d+$/.test(url)
    ? detail({ scores: false, panelDone: true, waitingFor: [], panel: { scores: [{ name: 'Chair', total: 75, marks: { k: 45, c: 30 }, changes: [] }], oral: 75, final: 75, canRevise: false } })
    : { ...SECRETARY, closeProblems: { notScored: [], tooFew: [], assessments: [], drafts: [], unconfirmed: [], queried: [] } } }));
  client.post.mockResolvedValue({ data: { message: 'The interview panel is closed. Thank you.' } });
  renderPage();
  await user.click(await screen.findByText('Ann Strong'));
  expect(await screen.findByText("The panel's marks")).toBeInTheDocument();
  expect(screen.queryByText('Your marks')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: /All candidates/ }));
  await user.click(await screen.findByRole('button', { name: 'Close the panel' }));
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
