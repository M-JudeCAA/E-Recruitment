import { ageRequirementText } from './ageRequirement';
import { MINIMUM_DEGREE_CLASS_LABELS } from './educationOptions';

// The Essential Requirements an advert lists: the requisition's own wording
// (essentialRequirements), plus each limit the system checks - unless that
// wording already says it. A requirement read from the requisition is the
// same requirement as the check suggested from it ("Bachelor's degree in
// HRM" and "Minimum education: Bachelor's Degree"), so it is said once, in
// the requisition's words. A check the wording doesn't mention (one HR added)
// is still listed.
const COVERED_BY = {
  education: /\b(degree|diploma|certificate|bachelor'?s?|masters?|qualification|graduate|phd|doctorate)\b/i,
  experience: /\bexperience\b/i,
  age: /\b(age|aged|years? old)\b/i,
  flyingHours: /\bflying\b|\bflight hours\b/i,
  degreeClass: /\b(c?gpa|class)\b/i,
  examGrades: /\b(o-?level|a-?level|u\.?c\.?e|u\.?a\.?c\.?e|credit|principal pass)\b/i,
  // Suggested from the requirement's field - the wording names it.
  field: /./
};

export function essentialRequirementItems(vacancy = {}) {
  const wording = (vacancy.essentialRequirements || []).filter((r) => typeof r === 'string' && r.trim());
  const said = (kind) => wording.some((r) => COVERED_BY[kind].test(r));
  const age = ageRequirementText(vacancy.minimumAge, vacancy.maximumAge);
  return [
    ...(vacancy.minimumEducationLevel && !said('education') ? [`Minimum education: ${vacancy.minimumEducationLevel}`] : []),
    ...(vacancy.minimumExperienceYears && !said('experience') ? [`Minimum experience: ${vacancy.minimumExperienceYears} year(s)`] : []),
    ...(age && !said('age') ? [age] : []),
    ...(vacancy.minimumFlyingHours && !said('flyingHours') ? [`Minimum flying hours: ${vacancy.minimumFlyingHours}`] : []),
    ...(vacancy.minimumDegreeClass && !said('degreeClass') ? [`Minimum class of degree: ${MINIMUM_DEGREE_CLASS_LABELS[vacancy.minimumDegreeClass] || vacancy.minimumDegreeClass}`] : []),
    ...(said('examGrades') ? [] : (vacancy.requiredExamGrades || []).map((r) => `${r.level === 'ALevel' ? 'A-Level' : 'O-Level'} ${r.subject}: grade ${r.minGrade} or better`)),
    ...(vacancy.preferredFieldOfStudy && !said('field') ? [`Preferred field of study: ${vacancy.preferredFieldOfStudy}`] : []),
    ...wording
  ];
}
