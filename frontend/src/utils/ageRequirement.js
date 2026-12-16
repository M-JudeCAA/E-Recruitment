// How a vacancy's age limit reads wherever it is shown: "Aged 25 to 40",
// "Aged 40 or under", "Aged 25 or over"; '' when there is none.
export function ageRequirementText(minimumAge, maximumAge) {
  const min = Number(minimumAge) || null;
  const max = Number(maximumAge) || null;
  if (min && max) return `Aged ${min} to ${max}`;
  if (max) return `Aged ${max} or under`;
  if (min) return `Aged ${min} or over`;
  return '';
}
