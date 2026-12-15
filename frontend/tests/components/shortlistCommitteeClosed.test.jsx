import React from 'react';
import { screen } from '@testing-library/react';

vi.mock('../../src/models/staffApiClient', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } }));
// eslint-disable-next-line import/first
import staffClient from '../../src/models/staffApiClient';
// eslint-disable-next-line import/first
import { ConfirmProvider } from '../../src/components/ConfirmDialog';
// eslint-disable-next-line import/first
import { ErrorDialogProvider } from '../../src/components/ErrorDialog';
// eslint-disable-next-line import/first
import ShortlistCommittee from '../../src/components/ShortlistCommittee';
// eslint-disable-next-line import/first
import { renderAt } from '../helpers';

// A closed shortlisting committee scored the current way (scoring 2): the
// applicants who passed are the proposed interview shortlist - a Principal HR
// Officer or Manager sends it to the DHRA, no number chosen (15 Dec 2026) -
// and the shortlisting report can be printed.

const row = (applicationId, rank, band, score) => ({
  applicationId, rank, band, score, essentialPoints: band === 'Passed' ? 70 : 0, desirablePoints: score - (band === 'Passed' ? 70 : 0),
  candidateName: `Applicant ${applicationId}`, consensus: 'Unanimous', criteria: [], raters: [], disputed: []
});

beforeEach(() => {
  staffClient.get.mockResolvedValue({
    data: {
      vacancy: { id: 3, positionsRequired: 1 }, poolCount: 3, internalDomains: ['caa.co.ug'], unverifiedInternal: [],
      exercise: {
        id: 7, status: 'Closed', scoring: 2, nominationStatus: 'Approved', criteria: [{ id: 'e1', kind: 'Essential', label: 'Degree', weight: 1 }],
        members: [], decisions: [], ratingChanges: [], proposedCount: 0, approvedCount: 0, disputedCount: 0, passedToSend: 2, sentToDhra: null,
        results: [row(1, 1, 'Passed', 94), row(2, 2, 'Passed', 80), row(3, 3, 'Failed', 20)]
      }
    }
  });
});

const renderAs = (staffRole) => renderAt('/hr/vacancy/3', (
  <ErrorDialogProvider><ConfirmProvider>
    <ShortlistCommittee vacancy={{ id: 3, positionsRequired: 1 }} staffRole={staffRole} />
  </ConfirmProvider></ErrorDialogProvider>
));

test('everyone who passed is the proposed shortlist; a Principal HR Officer sends it to the DHRA', async () => {
  renderAs('Principal_HR_Officer');
  expect(await screen.findByText(/everyone the committee passed: 2 applicant\(s\), in its order/)).toBeInTheDocument();
  expect(screen.queryByLabelText('How many to interview')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Send to the DHRA/ })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Print the shortlisting report/ })).toBeInTheDocument();
});

test('a Senior HR Officer sees who sends it, with no button', async () => {
  renderAs('Senior_HR_Officer');
  expect(await screen.findByText(/A Principal HR Officer or Manager reviews it and sends it to the DHRA/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Send to the DHRA/ })).not.toBeInTheDocument();
});
