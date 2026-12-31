import React from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import DocumentsStep, { uploadError } from '../../src/views/apply-wizard/DocumentsStep';
import { evidenceRequirements } from '../../src/utils/screeningEvidence';

// UAT-031: academic evidence is listed under Academic documents (uploaded
// once, described against it); "Evidence for this role" keeps the rest.
const vacancy = {
  minimumDegreeClass: 'SecondUpper', minimumAge: 21,
  disqualifyingRequirements: [{ id: 'd1', text: 'Degree in IT?', evidenceRequired: true, evidenceLabel: 'Degree certificate or academic transcript' }]
};

const renderStep = (documents = []) => render(
  <DocumentsStep applicationId={1} documents={documents} onDocumentsChange={() => {}}
    evidence={evidenceRequirements(vacancy, { d1: true })} />
);

test('academic evidence is listed under Academic documents, not asked for again', () => {
  renderStep();
  const asked = screen.getByText(/This role asks for this academic evidence/).parentElement;
  expect(within(asked).getByText(/Academic transcript showing your class of degree/)).toBeInTheDocument();
  expect(within(asked).getByText(/Degree certificate or academic transcript/)).toBeInTheDocument();
  // Only the proof of age is left as separate evidence.
  expect(screen.getByText('Evidence for this role')).toBeInTheDocument();
  expect(screen.getByText('Proof of your date of birth')).toBeInTheDocument();
  expect(screen.getAllByText(/Academic transcript showing your class of degree/)).toHaveLength(1);
});

test('an academic document can be attached only once it is described', async () => {
  const user = userEvent.setup();
  renderStep();
  const input = () => document.querySelectorAll('input[type=file]')[0];
  expect(input()).toBeDisabled();
  await user.type(screen.getAllByLabelText(/Description/)[0], 'BSc IT transcript');
  expect(input()).not.toBeDisabled();
});

test('only academic documents and evidence are taken - no CV, other documents or cover letter', () => {
  renderStep();
  expect(screen.queryByText('Your CV')).not.toBeInTheDocument();
  expect(screen.queryByText('Other relevant documents')).not.toBeInTheDocument();
  expect(screen.queryByText(/Cover letter/)).not.toBeInTheDocument();
  expect(document.querySelectorAll('input[type=file]')).toHaveLength(2); // academic + proof of age
});

test('the 20 MB for the whole application is shown with what is used', () => {
  renderStep([{ id: 4, category: 'Academic', label: 'Degree', sizeBytes: 5.5 * 1024 * 1024, fileUrl: '/api/files/d.pdf', originalName: 'd.pdf' }]);
  expect(screen.getByText(/up to 20 MB together/)).toBeInTheDocument();
  expect(screen.getByText('5.5 MB used')).toBeInTheDocument();
});

test('a CV or other documents attached earlier are listed to remove', () => {
  renderStep([{ id: 5, category: 'CV', label: 'CV', fileUrl: '/api/files/cv.pdf', originalName: 'my-cv.pdf' }]);
  expect(screen.getByText('Attached earlier')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Remove my-cv.pdf' })).toBeInTheDocument();
});

test('every upload states the limit, and a failure says what to do', () => {
  renderStep();
  expect(screen.getAllByText(/up to 10 MB/).length).toBeGreaterThan(1);
  expect(uploadError({ code: 'ECONNABORTED' })).toMatch(/took too long/);
  expect(uploadError({})).toMatch(/connection was lost/);
  expect(uploadError({ response: { status: 413 } })).toMatch(/10 MB/);
  expect(uploadError({ response: { status: 400, data: { error: 'Nope' } } })).toBe('Nope');
});

test('academic evidence uploaded separately on an older draft is shown with the academic documents', () => {
  renderStep([{ id: 9, category: 'Evidence', evidenceKey: 'transcript', label: 'Academic transcript showing your class of degree', fileUrl: '/api/files/x.pdf', originalName: 'transcript.pdf' }]);
  expect(screen.getByText(/transcript\.pdf/)).toBeInTheDocument();
});
