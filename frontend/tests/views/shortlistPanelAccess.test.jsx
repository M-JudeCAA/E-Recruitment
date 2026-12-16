import React from 'react';
import { screen, waitFor, within } from '@testing-library/react';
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

// A committee member with 30 applicants: every third one still to rate, one
// stood down from, the first two in the calibration set.
const name = (n) => `Applicant ${String(n).padStart(2, '0')}`;
const APPLICANTS = Array.from({ length: 30 }, (_, i) => {
  const n = i + 1;
  return {
    applicationId: 100 + n, candidateName: name(n), calibration: n <= 2,
    conflict: n === 30, rated: n % 3 === 0 ? 0 : 1, complete: n === 30 || n % 3 !== 0
  };
});
const CTX = {
  name: 'Grace', isChair: false, stage: 'Rating', submittedAt: null, ratingDeadline: null,
  vacancy: { jobRef: 'UCAA/ADV/EXT/001/2026', title: 'ICT Officer' },
  criteria: [{ id: 'e1', kind: 'Essential', label: 'Degree' }], applicants: APPLICANTS
};

function detail(applicationId) {
  const a = APPLICANTS.find((x) => x.applicationId === applicationId);
  return {
    applicationId, candidate: { fullName: a.candidateName, candidateType: 'External' }, documents: [],
    criteria: CTX.criteria, ratings: {}, editable: true, conflict: null
  };
}

beforeEach(() => {
  client.get.mockImplementation((url) => {
    const match = url.match(/applicants\/(\d+)$/);
    return Promise.resolve({ data: match ? detail(Number(match[1])) : CTX });
  });
});

const renderPage = () => renderAt('/shortlist-panel/tok', <ConfirmProvider><ShortlistPanelAccess /></ConfirmProvider>, { route: '/shortlist-panel/:token' });
const rows = () => screen.getAllByRole('button').filter((b) => /^Applicant \d\d/.test(b.textContent));

describe('the committee member\'s list of applicants', () => {
  test('is paged', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText(name(1));
    expect(rows()).toHaveLength(25);
    expect(screen.getByText(/Showing 1-25 of 30 applicants/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /next/i }));
    expect(rows()).toHaveLength(5);
    expect(screen.getByText(name(30))).toBeInTheDocument();
  });

  test('filters by where each applicant stands, and searches by name', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText(name(1));

    await user.click(screen.getByRole('button', { name: /To rate/ }));
    expect(rows().map((r) => r.textContent.slice(0, 12))).toEqual([3, 6, 9, 12, 15, 18, 21, 24, 27].map(name));

    await user.click(screen.getByRole('button', { name: /Stood down/ }));
    expect(rows()).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: /Calibration/ }));
    expect(rows().map((r) => r.textContent.slice(0, 12))).toEqual([name(1), name(2)]);

    await user.click(screen.getByRole('button', { name: /^All/ }));
    await user.type(screen.getByLabelText('Search applicants by name'), '1');
    expect(rows()).toHaveLength(12); // 01, 10-19, 21
    await user.type(screen.getByLabelText('Search applicants by name'), 'x');
    expect(screen.getByText('No applicants match.')).toBeInTheDocument();
  });

  test('prev and next walk the list as it was filtered', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText(name(1));
    await user.click(screen.getByRole('button', { name: /To rate/ }));
    await user.click(screen.getByText(name(6)));

    expect(await screen.findByText('Applicant 2 of 9 (filtered from 30)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next applicant' }));
    await waitFor(() => expect(screen.getByText('Applicant 3 of 9 (filtered from 30)')).toBeInTheDocument());
    expect(within(screen.getByRole('heading', { level: 3, name: name(9) })).getByText(name(9))).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /All applicants/ }));
    expect(rows()).toHaveLength(9); // the filter is kept
  });
});

describe('the two-step sign-in', () => {
  const needCode = () => Promise.reject({ response: { status: 401, data: { code: 'VERIFICATION_REQUIRED', name: 'Grace', email: 'g***@caa.co.ug', vacancy: CTX.vacancy, codeSent: false } } });

  test('the link alone shows the code screen; the emailed code opens the page', async () => {
    const user = userEvent.setup();
    let signedIn = false;
    client.get.mockImplementation((url) => (signedIn ? Promise.resolve({ data: url.match(/applicants\/\d+$/) ? detail(101) : CTX }) : needCode()));
    client.post.mockImplementation((url) => {
      if (url.endsWith('/code')) return Promise.resolve({ data: { message: 'We have emailed a code to g***@caa.co.ug.', minutes: 1 } });
      if (url.endsWith('/verify')) { signedIn = true; return Promise.resolve({ data: { message: 'Signed in.' } }); }
      return Promise.reject(new Error('unexpected'));
    });
    renderPage();

    expect(await screen.findByText(/Confirm it's you/)).toBeInTheDocument();
    expect(screen.getByText('g***@caa.co.ug')).toBeInTheDocument();
    expect(screen.queryByText(name(1))).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Email me a code' }));
    expect(client.post).toHaveBeenCalledWith('/api/shortlist-panel/tok/code');
    await user.type(screen.getByLabelText('Code from the email'), '123456');
    await user.click(screen.getByRole('button', { name: 'Open the page' }));
    expect(client.post).toHaveBeenCalledWith('/api/shortlist-panel/tok/verify', { code: '123456' });
    expect(await screen.findByText(name(1))).toBeInTheDocument();
  });

  test('a wrong code says so and stays on the code screen', async () => {
    const user = userEvent.setup();
    client.get.mockImplementation(needCode);
    client.post.mockImplementation((url) => (url.endsWith('/verify')
      ? Promise.reject({ response: { status: 400, data: { error: 'That code is not right - 2 attempts left', code: 'CODE_WRONG' } } })
      : Promise.resolve({ data: { message: 'Sent.', minutes: 1 } })));
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Email me a code' }));
    await user.type(screen.getByLabelText('Code from the email'), '000000');
    await user.click(screen.getByRole('button', { name: 'Open the page' }));
    expect(await screen.findByText('That code is not right - 2 attempts left')).toBeInTheDocument();
  });
});

describe('a member with a UCAA address', () => {
  test('signs in with Microsoft instead of a code', async () => {
    const user = userEvent.setup();
    let signedIn = false;
    client.get.mockImplementation(() => (signedIn
      ? Promise.resolve({ data: CTX })
      : Promise.reject({ response: { status: 401, data: {
        code: 'VERIFICATION_REQUIRED', method: 'microsoft', signInUrl: `${window.location.origin}/shortlist-panel/tok`,
        name: 'Grace', email: 'g***@caa.co.ug', vacancy: CTX.vacancy
      } } })));
    client.post.mockImplementation((url, body) => {
      if (url.endsWith('/entra') && body.idToken === 'id-token') { signedIn = true; return Promise.resolve({ data: { message: 'Signed in.' } }); }
      return Promise.reject(new Error('unexpected'));
    });
    renderPage();
    expect(await screen.findByText(/Sign in with your UCAA account/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Email me a code' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Sign in with Microsoft' }));
    expect(await screen.findByText(name(1))).toBeInTheDocument();
  });
});

// UAT, 14 Dec 2026: the secretary doesn't rate, prepares and locks the
// assessment sheet; the chair opens rating, starts the joint review and
// closes - and so can the secretary.
describe('the chair and the secretary', () => {
  const SETUP = {
    ...CTX, stage: 'Setup', applicants: [], rates: false, isSecretary: true,
    criteria: [{ id: 'e1', kind: 'Essential', label: 'Degree in ICT', weight: 5 }],
    setup: { sheetLockedAt: null, sheetLockedBy: null, ratersPerApplicant: 3, calibrationCount: 10, canEditSheet: true, canOpen: false, openProblems: ['Lock the assessment sheet first.'] }
  };

  test('the secretary edits the assessment sheet and locks it before rating opens', async () => {
    const user = userEvent.setup();
    client.get.mockResolvedValue({ data: SETUP });
    client.post.mockResolvedValue({ data: { ...SETUP, setup: { ...SETUP.setup, sheetLockedAt: new Date().toISOString(), sheetLockedBy: 'Grace (secretary)' } } });
    renderPage();
    expect(await screen.findByDisplayValue('Degree in ICT')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Lock the assessment sheet/ }));
    expect(client.post).toHaveBeenCalledWith('/api/shortlist-panel/tok/sheet/lock');
    expect(await screen.findByText(/locked by Grace \(secretary\)/)).toBeInTheDocument();
    expect(screen.queryByDisplayValue('Degree in ICT')).not.toBeInTheDocument(); // read-only once locked
    expect(screen.getByText('Degree in ICT')).toBeInTheDocument();
  });

  test('the chair opens rating once the sheet is locked', async () => {
    const user = userEvent.setup();
    const ready = { ...SETUP, isSecretary: false, isChair: true, rates: true, setup: { ...SETUP.setup, canEditSheet: false, canOpen: true, openProblems: [], sheetLockedAt: new Date().toISOString(), sheetLockedBy: 'Sec (secretary)' } };
    client.get.mockResolvedValueOnce({ data: ready }).mockResolvedValue({ data: { ...CTX, isChair: true } });
    client.post.mockResolvedValue({ data: { message: 'Rating is open' } });
    renderPage();
    expect(screen.queryByRole('button', { name: /Lock the assessment sheet/ })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Open rating' }));
    await user.click(screen.getAllByRole('button', { name: 'Open rating' }).at(-1));
    expect(client.post).toHaveBeenCalledWith('/api/shortlist-panel/tok/open');
    expect(await screen.findByText(name(1))).toBeInTheDocument();
  });

  test('the secretary rates nobody: no list of applicants, the committee\'s progress instead', async () => {
    client.get.mockResolvedValue({ data: { ...CTX, isSecretary: true, rates: false, applicants: [], progress: [{ name: 'Chair', isChair: true, submitted: false, assigned: 20 }] } });
    renderPage();
    expect(await screen.findByText("The committee's progress")).toBeInTheDocument();
    expect(screen.getByText(/Chair \(chair\): not submitted yet · 20 applicants/)).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'My ratings' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Close rating/ })).not.toBeInTheDocument();
  });

  test('the chair starts the joint review only once every member has submitted', async () => {
    client.get.mockResolvedValue({ data: { ...CTX, isChair: true, progress: [{ name: 'Tom', submitted: false, assigned: 10 }], moderation: { allowed: true, pending: ['Tom'] } } });
    renderPage();
    expect(await screen.findByRole('button', { name: 'Close rating and start the joint review' })).toBeDisabled();
    expect(screen.getByText(/Still to submit: Tom/)).toBeInTheDocument();
  });

  test('at the joint review the secretary closes the exercise once nothing is disputed', async () => {
    const user = userEvent.setup();
    client.get.mockResolvedValue({ data: { ...CTX, stage: 'Moderation', isSecretary: true, rates: false, applicants: [], disputes: [], progress: [], close: { allowed: true, disputed: [] } } });
    client.post.mockResolvedValue({ data: { message: 'The shortlisting exercise is closed. Thank you.' } });
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Close the exercise' }));
    await user.click(screen.getAllByRole('button', { name: 'Close the exercise' }).at(-1));
    expect(client.post).toHaveBeenCalledWith('/api/shortlist-panel/tok/close');
    expect(await screen.findByText(/The shortlisting exercise is closed/)).toBeInTheDocument();
  });
});
