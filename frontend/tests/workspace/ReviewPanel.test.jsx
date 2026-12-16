import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ReviewPanel from '../../src/components/workspace/ReviewPanel';
import staffClient from '../../src/models/staffApiClient';

vi.mock('../../src/models/staffApiClient', () => ({ default: { get: vi.fn(), patch: vi.fn(), post: vi.fn() } }));
vi.mock('../../src/components/ConfirmDialog', () => ({ useConfirm: () => vi.fn() }));

// The Inbox's "Review" side panel for a vacancy waiting for approval.
const vacancy = {
  id: 6, jobRef: 'UCAA/ADV/EXT/006/2026', title: 'Records Officer', postingType: 'External', positionsRequired: 2,
  deadline: '2026-10-22T20:59:59.999Z', salaryScale: 'U4', createdBy: { name: 'Alice HR' },
  department: { name: 'Human Resource', directorate: { name: 'Human Resource and Administration' } },
  requisitionDocumentName: 'Job Opening Request.docx'
};
const open = (data) => {
  staffClient.get.mockResolvedValue({ data });
  return render(
    <MemoryRouter>
      <ReviewPanel item={{ review: { type: 'vacancy', vacancyId: 6 } }} staffRole="Manager" onClose={() => {}} onDone={() => {}} />
    </MemoryRouter>
  );
};

describe('reviewing a vacancy from the Inbox', () => {
  // Every vacancy is created from a requisition, and each fact read from it
  // is kept as { label, value, confidence }. Showing that object instead of
  // its value used to blank the whole page for the approver.
  test('shows the EXCO approval read from the requisition', async () => {
    open({
      ...vacancy,
      requisitionDetails: { fields: { excoReference: { label: 'EXCO approval', value: 'EXCO MIN 34671/2026', confidence: 'high' } } }
    });
    expect(await screen.findByText('EXCO MIN 34671/2026')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Return for changes' })).toBeInTheDocument();
  });

  test('falls back to the document\'s name when no EXCO reference was read', async () => {
    open({ ...vacancy, requisitionDetails: { fields: {} } });
    expect(await screen.findByText('Job Opening Request.docx')).toBeInTheDocument();
  });

  test('a vacancy from before requisitions still opens', async () => {
    open({ ...vacancy, requisitionDetails: null, requisitionDocumentName: null });
    expect(await screen.findByText('UCAA/ADV/EXT/006/2026')).toBeInTheDocument();
    expect(screen.getByText('Alice HR')).toBeInTheDocument();
  });

  test('warns the approver about an exception they will be asked to authorise', async () => {
    open({ ...vacancy, requisitionDetails: { fields: {}, jdException: { reason: 'Urgent' } } });
    expect(await screen.findByText(/job description is not approved/)).toBeInTheDocument();
  });

  test('says so when the item is no longer waiting', async () => {
    open(null);
    expect(await screen.findByText('This is no longer waiting for a decision.')).toBeInTheDocument();
  });
});

const openItem = (item, data) => {
  staffClient.get.mockResolvedValue({ data });
  return render(
    <MemoryRouter>
      <ReviewPanel item={{ title: 'Pilot', kind: 'x', ...item }} staffRole="Director" onClose={() => {}} onDone={() => {}} />
    </MemoryRouter>
  );
};

const PENDING_PANEL = [{
  panelId: 31, submittedAt: '2026-12-10T08:00:00Z', submittedBy: { name: 'Sam SHRO' },
  vacancy: { id: 7, jobRef: 'REF/7', title: 'Pilot' },
  panelists: [
    { id: 1, name: 'Dr Kato', title: 'Director Operations', isChair: true },
    { id: 2, name: 'Ann Auma', title: 'Senior Pilot', isSecretary: true },
    { id: 3, name: 'Joe Outsider', externalReason: 'Aviation medicine expert' }
  ]
}];

describe('the DHRA reviews the interview panel from the Inbox', () => {
  test('the panelists, with their titles and roles, and the decision buttons', async () => {
    openItem({ review: { type: 'interviewPanel', vacancyId: 7, panelId: 31 } }, PENDING_PANEL);
    expect(await screen.findByText('Dr Kato')).toBeInTheDocument();
    expect(staffClient.get).toHaveBeenCalledWith('/api/interview-panels/nominations/pending');
    expect(screen.getByText('Senior Pilot')).toBeInTheDocument();
    expect(screen.getByText('From outside UCAA: Aviation medicine expert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve panel' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Return to HR' })).toBeInTheDocument();
  });

  test('a Manager sees it view-only: no buttons, and it says who decides', async () => {
    openItem({ review: { type: 'interviewPanel', vacancyId: 7, panelId: 31, viewOnly: true } }, PENDING_PANEL);
    expect(await screen.findByText('Dr Kato')).toBeInTheDocument();
    expect(screen.getByText(/the DHRA, or whoever they delegate to, decides/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve panel' })).not.toBeInTheDocument();
  });

  test('a panel already decided is no longer waiting', async () => {
    openItem({ review: { type: 'interviewPanel', vacancyId: 7, panelId: 99 } }, PENDING_PANEL);
    expect(await screen.findByText('This is no longer waiting for a decision.')).toBeInTheDocument();
  });
});

test('a handover shows the place, the substitute, who asked and what happens to the work', async () => {
  openItem({
    review: {
      type: 'handover', id: 5, vacancyId: 7, kind: 'Interview', what: 'interview panel', tab: 'interviews', fromName: 'Dr Kato', fromRole: 'Chair',
      name: 'Owen Okello', email: 'owen@caa.co.ug', title: null, externalReason: null, reason: 'Away on duty', askedBy: 'Sam SHRO', askedAt: '2026-12-12T08:00:00Z'
    }
  });
  expect(await screen.findByText('Chair of the interview panel')).toBeInTheDocument();
  expect(screen.getByText('Owen Okello (owen@caa.co.ug)')).toBeInTheDocument();
  expect(screen.getByText('Sam SHRO')).toBeInTheDocument();
  expect(screen.getByText(/Marks they submitted still count/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Approve handover' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Refuse' })).toBeInTheDocument();
});

test('sending the shortlist lists the passes in the committee\'s order', async () => {
  openItem({ review: { type: 'sendShortlist', vacancyId: 7 } }, {
    vacancy: { id: 7, jobRef: 'REF/7', title: 'Pilot' },
    exercise: {
      status: 'Closed', sentToDhra: null, passedToSend: 1,
      results: [{ applicationId: 1, candidateName: 'Ann', rank: 1, band: 'Passed', score: 82 }, { applicationId: 2, candidateName: 'Bob', rank: 2, band: 'Failed', score: 50 }]
    }
  });
  expect(await screen.findByText('1. Ann')).toBeInTheDocument();
  expect(screen.queryByText('2. Bob')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Send to the DHRA' })).toBeInTheDocument();
});

test('a report with the DHRA opens the report, with nothing to decide', async () => {
  openItem({ review: { type: 'exco', report: 'Interview', vacancyId: 7, what: 'interview report' } });
  expect(await screen.findByRole('button', { name: /Open the interview report/ })).toBeInTheDocument();
  expect(screen.getByText(/is with you to present to EXCO/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Approve/ })).not.toBeInTheDocument();
});
