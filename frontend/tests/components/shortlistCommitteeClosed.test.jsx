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
// applicants who passed count as qualified, so HR can propose the interview
// shortlist - and print the shortlisting report.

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
        members: [], decisions: [], ratingChanges: [], proposedCount: 0, approvedCount: 0, disputedCount: 0,
        results: [row(1, 1, 'Passed', 94), row(2, 2, 'Passed', 80), row(3, 3, 'Failed', 20)]
      }
    }
  });
});

test('the applicants who passed are the qualified ones; the report can be printed', async () => {
  renderAt('/hr/vacancy/3', (
    <ErrorDialogProvider><ConfirmProvider>
      <ShortlistCommittee vacancy={{ id: 3, positionsRequired: 1 }} staffRole="Senior_HR_Officer" />
    </ConfirmProvider></ErrorDialogProvider>
  ));
  expect(await screen.findByText(/^2 qualified\./)).toBeInTheDocument();
  expect(screen.getByLabelText('How many to interview')).toHaveAttribute('max', '2');
  expect(screen.getByRole('button', { name: /Print the shortlisting report/ })).toBeInTheDocument();
});
