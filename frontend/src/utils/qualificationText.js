// One line for an education entry: "Bachelor's degree in Human Resource
// Management". Candidates often type the whole qualification as the field
// of study ("Bachelor of Human Resource Management") - then that is shown
// on its own, not "Bachelors in Bachelor of ...".
const LEVEL_WORDS = {
  OLevel: 'O-Level', ALevel: 'A-Level', Certificate: 'Certificate', Diploma: 'Diploma',
  Bachelors: 'Bachelor\'s degree', Postgraduate: 'Postgraduate diploma', Masters: 'Master\'s degree', PhD: 'PhD'
};

const NAMES_A_QUALIFICATION = /^(bachelor|master|doctor|diploma|higher diploma|national diploma|ordinary diploma|postgraduate|post-graduate|post graduate|certificate|advanced certificate|phd|ph\.d|b\.?\s?sc|bsc|b\.?\s?a\b|b\.?\s?com|bba|m\.?\s?sc|msc|mba|m\.?\s?a\b|llb|llm)\b/i;

export function levelWords(entry) {
  return entry.qualificationLevelText || LEVEL_WORDS[entry.qualificationLevel] || entry.qualificationLevel || '';
}

export function qualificationText(entry) {
  const field = String(entry.fieldOfStudy || '').trim();
  const level = levelWords(entry);
  if (!field) return level;
  if (!level || NAMES_A_QUALIFICATION.test(field)) return field;
  return `${level} in ${field}`;
}
