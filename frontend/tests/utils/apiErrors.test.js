import { describe, expect, test } from 'vitest';
import { apiError, blockingError } from '../../src/utils/apiErrors';

const refused = (data) => ({ response: { data } });

describe('how refusals are shown', () => {
  test('the message, the code and any list the refusal carries', () => {
    expect(apiError(refused({ error: 'Nope', code: 'X' }))).toEqual({ message: 'Nope', code: 'X', items: [] });
    expect(apiError(new Error('Network Error'), 'Could not save').message).toBe('Could not save');
    expect(apiError(refused({ error: 'Upload these', missing: [{ key: 'a', label: 'Degree certificate' }] })).items).toEqual(['Degree certificate']);
  });

  test('a self-approval is a blocking refusal, with what to do next', () => {
    const shown = blockingError(refused({ error: 'You submitted this nomination - another Director must decide it', code: 'SELF_APPROVAL' }));
    expect(shown).toMatchObject({ title: 'Someone else must approve this', message: 'You submitted this nomination - another Director must decide it' });
    expect(shown.next).toMatch(/another approver/);
  });

  test('a list spelled out in the message is listed once', () => {
    const shown = blockingError(refused({
      error: 'Three referees are required before submitting. Referee 1: the phone number is not valid.',
      code: 'REFEREES_INVALID', problems: ['Referee 1: the phone number is not valid.']
    }));
    expect(shown.message).toBe('Three referees are required before submitting.');
    expect(shown.items).toEqual(['Referee 1: the phone number is not valid.']);
  });

  test('anything else stays inline', () => {
    expect(blockingError(refused({ error: 'Enter a name', code: 'NAME' }))).toBeNull();
    expect(blockingError(refused({ error: 'Server error' }))).toBeNull();
  });
});
