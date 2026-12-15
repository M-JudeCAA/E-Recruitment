import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import InfoTip from '../../src/components/InfoTip';
import { CriteriaEditor } from '../../src/components/ShortlistCommittee';
import { SheetEditor } from '../../src/components/InterviewPanel';

// The assessment sheets as agreed at UAT on 14 Dec 2026: weights strongest
// first with 5 the default, an (i) explaining them, criteria up to 600
// characters, "An applicant must have" in place of "can miss", and the
// interview score sheet saying where its marks go over 100.

describe('InfoTip', () => {
  test('opens on hover and focus, stays open on a tap, closes on Escape', () => {
    render(<InfoTip label="About weights">Weights explained</InfoTip>);
    const button = screen.getByRole('button', { name: 'About weights' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.mouseEnter(button.parentElement);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Weights explained');
    expect(button).toHaveAttribute('aria-describedby', screen.getByRole('tooltip').id);
    fireEvent.mouseLeave(button.parentElement);
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.click(button);
    fireEvent.mouseLeave(button.parentElement);
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
});

describe('the committee\'s assessment sheet', () => {
  const SHEET = [
    { id: 'aaa111', kind: 'Essential', label: 'Degree', weight: 5 },
    { id: 'bbb222', kind: 'Essential', label: 'Typing 80 w.p.m.', weight: 1 },
    { id: 'ccc333', kind: 'Desirable', label: 'Masters', weight: 5 }
  ];

  test('weights run from 5 - Heavy to 1 - Light, and a new criterion starts at 5', () => {
    render(<CriteriaEditor criteria={SHEET} onSave={() => {}} saving={false} />);
    const weight = screen.getAllByLabelText('Weight')[0];
    expect([...weight.options].map((o) => o.textContent)).toEqual(['5 - Heavy', '4', '3 - Medium', '2', '1 - Light']);
    fireEvent.click(screen.getByRole('button', { name: /Add criterion/ }));
    const weights = screen.getAllByLabelText('Weight');
    expect(weights[weights.length - 1]).toHaveValue('5');
    expect(screen.getByRole('button', { name: 'About weights' })).toBeInTheDocument();
  });

  test('says what an applicant must have, and marks each essential criterion', () => {
    render(<CriteriaEditor criteria={SHEET} onSave={() => {}} saving={false} />);
    expect(screen.getByText(/^An applicant must have the essential criteria/)).toBeInTheDocument();
    expect(screen.queryByText(/can miss/)).toBeNull();
    expect(screen.getByText('Must be met')).toBeInTheDocument(); // Degree: 58.3 points
    expect(screen.getByText('Can be offset')).toBeInTheDocument(); // Typing: 11.7 points
  });

  test('a criterion may be up to 600 characters', () => {
    render(<CriteriaEditor criteria={SHEET} onSave={() => {}} saving={false} />);
    const input = screen.getAllByLabelText('Criterion')[0];
    expect(input).toHaveAttribute('maxLength', '600');
    fireEvent.change(input, { target: { value: 'x'.repeat(550) } });
    expect(screen.getByText('550 of 600 characters')).toBeInTheDocument();
  });
});

describe('the interview score sheet', () => {
  const SHEET = [
    { id: 'c1', label: 'Knowledge', maxMarks: 60 },
    { id: 'c2', label: 'Communication', maxMarks: 25 },
    { id: 'c3', label: 'Teamwork', maxMarks: 15 }
  ];

  test('says on the criterion where the marks go over 100; the total stays red and Save is off', () => {
    render(<SheetEditor criteria={SHEET} competencyWeight={0} editable onSave={() => {}} busy={false} />);
    expect(screen.queryByText(/go over 100/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Marks for criterion 2'), { target: { value: '35' } });
    // 60 + 35 = 95 is fine; the third criterion takes it to 110.
    expect(screen.getByLabelText('Marks for criterion 3')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/up to this criterion they add up to 110\. Give it 5 marks or fewer/)).toBeInTheDocument();
    expect(screen.getByText('Total 110 / 100')).toHaveStyle({ color: 'var(--color-danger)' });
    expect(screen.getByRole('button', { name: /Save score sheet/ })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Marks for criterion 3'), { target: { value: '5' } });
    expect(screen.queryByText(/go over 100/)).toBeNull();
    expect(screen.getByRole('button', { name: /Save score sheet/ })).toBeEnabled();
  });

  test('when the criteria above already use all 100 marks, it says so', () => {
    render(<SheetEditor criteria={[{ id: 'c1', label: 'Knowledge', maxMarks: 100 }, { id: 'c2', label: 'Extra', maxMarks: 10 }]} competencyWeight={0} editable onSave={() => {}} busy={false} />);
    expect(screen.getByText(/already use all 100 marks/)).toBeInTheDocument();
  });
});
