import { describe, expect, test } from 'vitest';
import { ageRequirementText } from '../../src/utils/ageRequirement';

describe('how an age limit reads', () => {
  test('a range, an upper or a lower limit, or nothing', () => {
    expect(ageRequirementText(25, 40)).toBe('Aged 25 to 40');
    expect(ageRequirementText(null, 40)).toBe('Aged 40 or under');
    expect(ageRequirementText('25', '')).toBe('Aged 25 or over');
    expect(ageRequirementText('', null)).toBe('');
  });
});
