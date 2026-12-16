import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ReportViewer from '../../src/components/ReportViewer';
import staffClient from '../../src/models/staffApiClient';

vi.mock('../../src/models/staffApiClient', () => ({ default: { get: vi.fn() } }));

// An exercise's report as HR sees it (17 Dec 2026): the signed copy, with
// who has signed, and the unsigned Word copy - previewed and downloaded.
const URL_ = '/api/documents/vacancies/5/interview-report';
const signing = {
  version: 2, frozenAt: '2026-12-16T09:00:00Z', signedCount: 1, complete: false,
  signers: [{ key: 'interview:1', name: 'Ann Chair', role: 'Chairperson', signedAt: '2026-12-16T10:00:00Z' }, { key: 'interview:2', name: 'Ben', role: 'Member', signedAt: null }]
};

beforeEach(() => {
  vi.clearAllMocks();
  staffClient.get.mockImplementation(async (url, opts) => {
    if (opts?.responseType === 'blob') return { data: new Blob(['docx']), headers: { 'content-disposition': 'attachment; filename="Oral interview report.docx"' } };
    if (url.includes('preview=1')) return { data: { title: 'Oral interview report', html: '<p>WORD COPY</p>' } };
    return { data: { title: 'Oral interview report', html: '<p>SIGNED COPY</p>', signing } };
  });
});

test('the signed copy with who still has to sign; the Word copy previewed and downloaded', async () => {
  const user = userEvent.setup();
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  render(<ReportViewer url={URL_} onClose={() => {}} />);
  expect(await screen.findByText('Signed by 1 of 2')).toBeInTheDocument();
  expect(screen.getByText(/Still to sign: Ben \(Member\)/)).toBeInTheDocument();
  expect(screen.getByTitle('Signed copy').getAttribute('srcdoc')).toContain('SIGNED COPY');

  await user.click(screen.getByRole('tab', { name: /Word copy/ }));
  expect(staffClient.get).toHaveBeenCalledWith(`${URL_}?format=docx&preview=1`);
  expect((await screen.findByTitle('Word copy')).getAttribute('srcdoc')).toContain('WORD COPY');
  expect(screen.getByText(/The Word copy has no signatures/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: /Download .docx/ }));
  expect(staffClient.get).toHaveBeenCalledWith(`${URL_}?format=docx`, { responseType: 'blob' });
  expect(URL.createObjectURL).toHaveBeenCalled();
  expect(click).toHaveBeenCalled();
});

test('a report from before signing says so', async () => {
  staffClient.get.mockResolvedValue({ data: { title: 'Shortlisting report', html: '<p>x</p>', signing: null } });
  render(<ReportViewer url="/api/documents/vacancies/5/shortlisting-report" onClose={() => {}} />);
  expect(await screen.findByText(/closed before reports were signed in the system/)).toBeInTheDocument();
});
