import { describe, expect, test } from 'vitest';
import { essentialRequirementItems } from '../../src/utils/advertRequirements';

describe('the essential requirements an advert lists', () => {
  const checks = { minimumEducationLevel: "Bachelor's Degree", minimumExperienceYears: 3, maximumAge: 40, preferredFieldOfStudy: 'Human Resource Management' };

  test('with no requisition wording, every check is listed', () => {
    expect(essentialRequirementItems(checks)).toEqual([
      "Minimum education: Bachelor's Degree", 'Minimum experience: 3 year(s)', 'Aged 40 or under', 'Preferred field of study: Human Resource Management'
    ]);
  });

  test('what the requisition already says is said once, in its words; a check it does not mention stays', () => {
    const items = essentialRequirementItems({
      ...checks,
      minimumDegreeClass: 'SecondLower',
      essentialRequirements: ["A Bachelor's degree in Human Resource Management", "At least 3 years' relevant experience in HR"]
    });
    expect(items).toEqual(['Aged 40 or under', 'Minimum class of degree: Second Class (Lower)', "A Bachelor's degree in Human Resource Management", "At least 3 years' relevant experience in HR"]);
  });
});
