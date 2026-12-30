import { DEGREE_CLASS_LABELS } from './educationOptions';

// One line for an education entry: "Bachelor's degree in Human Resource
// Management". Candidates often type the whole qualification as the field
// of study ("Bachelor of Human Resource Management") - then that is shown
// on its own, not "Bachelors in Bachelor of ...".
const LEVEL_WORDS = {
  OLevel: 'O-Level', ALevel: 'A-Level', Certificate: 'Certificate', Diploma: 'Diploma',
  Bachelors: 'Bachelor\'s degree', Postgraduate: 'Postgraduate diploma', Masters: 'Master\'s degree', PhD: 'PhD'
};

const NAMES_A_QUALIFICATION = /^(bachelor|master|doctor|diploma|higher diploma|national diploma|ordinary diploma|postgraduate|post-graduate|post graduate|certificate|advanced certificate|phd|ph\.d|b\.?\s?sc|bsc|b\.?\s?a\b|b\.?\s?com|bba|m\.?\s?sc|msc|mba|m\.?\s?a\b|llb|llm)\b/i;

// The name typed for an "Other" qualification, else the level in words (an
// entry from before levels keeps the text it was entered with).
export function levelWords(entry) {
  return entry.qualificationOther || LEVEL_WORDS[entry.qualificationLevel] || entry.qualificationLevelText || entry.qualificationLevel || '';
}

export function qualificationText(entry) {
  const field = String(entry.fieldOfStudy || '').trim();
  const level = levelWords(entry);
  if (!field) return level;
  if (!level || NAMES_A_QUALIFICATION.test(field)) return field;
  return `${level} in ${field}`;
}

// When it was studied, in words: "2015 - 2019", "since 2025, expected 2027",
// "2015 - 2017, discontinued". Entries from before statuses show their year.
export function studyYears(entry) {
  const span = (a, b) => (a && b ? (a === b ? String(b) : `${a} – ${b}`) : String(a || b || ''));
  if (entry.status === 'Ongoing') {
    const words = [entry.yearStarted && `since ${entry.yearStarted}`, entry.yearCompleted && `expected ${entry.yearCompleted}`].filter(Boolean).join(', ');
    return words ? `still studying, ${words}` : 'still studying';
  }
  const years = span(entry.yearStarted, entry.yearCompleted);
  if (entry.status === 'Discontinued') return years ? `${years}, discontinued` : 'discontinued';
  return years;
}

// The class of a qualification in words ("Second Class (Upper)"), or ''.
export function classWords(entry) {
  if (!entry.classOfDegree) return '';
  return entry.classOfDegree === 'Other' ? (entry.classOther || 'Other') : (DEGREE_CLASS_LABELS[entry.classOfDegree] || entry.classOfDegree);
}

// Institution, years and class: one line under the qualification's name.
export function educationDetails(entry) {
  return [entry.institution, studyYears(entry), classWords(entry)].filter(Boolean).join(' · ');
}
