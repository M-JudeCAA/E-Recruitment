// The choices on a candidate's education, training, certification and
// O-/A-Level entries. Mirrored from backend/src/utils/educationOptions.js,
// which enforces them - change both together (and frontend/tests/utils).

// --- Education ---------------------------------------------------------------

// A qualification's status. An entry from before statuses has none and
// counts as before (see countsTowardLevel).
export const EDUCATION_STATUSES = ['Completed', 'Ongoing', 'Discontinued'];
export const EDUCATION_STATUS_LABELS = { Completed: 'Completed', Ongoing: 'Ongoing (still studying)', Discontinued: 'Discontinued' };

// The qualification levels a candidate picks from (O-Level and A-Level are
// entered as results, not here). "Other" is not a level: the candidate types
// the qualification's name (Education.qualificationOther) and picks the level
// it is closest to, which is what screening reads.
export const EDUCATION_LEVELS = ['Certificate', 'Diploma', 'Bachelors', 'Postgraduate', 'Masters', 'PhD'];
export const EDUCATION_LEVEL_LABELS = {
  OLevel: 'O-Level', ALevel: 'A-Level', Certificate: 'Certificate', Diploma: 'Diploma', Bachelors: "Bachelor's degree",
  Postgraduate: 'Postgraduate diploma', Masters: "Master's degree", PhD: 'PhD'
};

// Class of degree (in place of the CGPA). The choices depend on the level.
export const DEGREE_CLASS_LABELS = {
  FirstClass: 'First Class', SecondUpper: 'Second Class (Upper)', SecondLower: 'Second Class (Lower)',
  ThirdClass: 'Third Class', Pass: 'Pass',
  SummaCumLaude: 'Summa cum laude', MagnaCumLaude: 'Magna cum laude', CumLaude: 'Cum laude', NoHonours: 'Graduated without honours',
  Distinction: 'Distinction', Merit: 'Merit', Credit: 'Credit',
  NotClassified: 'Not classified', Other: 'Other'
};
// [group label, [values]] per level; a level missing here has no class.
export const DEGREE_CLASS_GROUPS = {
  Bachelors: [
    ['Uganda, UK and Commonwealth', ['FirstClass', 'SecondUpper', 'SecondLower', 'ThirdClass', 'Pass']],
    ['United States', ['SummaCumLaude', 'MagnaCumLaude', 'CumLaude', 'NoHonours']],
    ['Other', ['NotClassified', 'Other']]
  ],
  Masters: [['', ['Distinction', 'Merit', 'Pass', 'NotClassified', 'Other']]],
  Postgraduate: [['', ['Distinction', 'Merit', 'Pass', 'NotClassified', 'Other']]],
  Diploma: [['', ['Distinction', 'Credit', 'Pass', 'NotClassified', 'Other']]],
  Certificate: [['', ['Distinction', 'Credit', 'Pass', 'NotClassified', 'Other']]]
};
export const classesFor = (level) => (DEGREE_CLASS_GROUPS[level] || []).flatMap(([, values]) => values);

// A vacancy's minimum class of degree (Vacancy.minimumDegreeClass) and how a
// bachelor's class compares with it. Only the Uganda/UK classes can be
// compared; any other class is left to HR (see evaluateDegreeClass).
export const MINIMUM_DEGREE_CLASSES = ['FirstClass', 'SecondUpper', 'SecondLower', 'Pass'];
export const MINIMUM_DEGREE_CLASS_LABELS = {
  FirstClass: 'First Class', SecondUpper: 'Second Class (Upper)', SecondLower: 'Second Class (Lower)', Pass: 'Pass or Third Class'
};
export const DEGREE_CLASS_RANK = { FirstClass: 4, SecondUpper: 3, SecondLower: 2, ThirdClass: 1, Pass: 1 };

// The standard Ugandan bands on the 5-point scale, used once to turn the
// CGPAs entered before into a class (migration 20261230090000).
export function classFromCgpa(cgpa) {
  const n = Number(cgpa);
  if (cgpa == null || cgpa === '' || !Number.isFinite(n)) return null;
  if (n >= 4.4) return 'FirstClass';
  if (n >= 3.6) return 'SecondUpper';
  if (n >= 2.8) return 'SecondLower';
  if (n >= 2.0) return 'Pass';
  return null;
}

// Whether an entry counts towards the level and class screening checks: only
// a completed qualification (or one from before statuses, which counted).
export const countsTowardLevel = (e) => !e.status || e.status === 'Completed';

// Whether the entry needs its proof on file: a qualification still being
// studied (a testimonial or admission letter), a certification in progress.
export const educationNeedsProof = (e) => e.status === 'Ongoing';

export const degreeClassText = (e) => (e.classOfDegree === 'Other' ? (e.classOther || 'Other') : DEGREE_CLASS_LABELS[e.classOfDegree] || null);
// What the qualification is called: the name typed for "Other", else the level.
export const qualificationName = (e) => e.qualificationOther || EDUCATION_LEVEL_LABELS[e.qualificationLevel] || e.qualificationLevelText || 'Qualification';

// --- Trainings and certifications ---------------------------------------------

export const TRAINING_STATUSES = ['Completed', 'Ongoing'];
export const CERTIFICATION_STATUSES = ['Active', 'InProgress', 'Expired'];
export const CERTIFICATION_STATUS_LABELS = { Active: 'Active', InProgress: 'In progress', Expired: 'Expired' };
export const certificationNeedsProof = (c) => c.status === 'InProgress';

// The entries whose proof is still to be attached before applying: what each
// is, in words, for the message.
export function missingProof(candidate) {
  return [
    ...(candidate?.education || []).filter((e) => educationNeedsProof(e) && !e.proofUrl)
      .map((e) => `${qualificationName(e)}${e.fieldOfStudy ? ` in ${e.fieldOfStudy}` : ''} (still studying) - a testimonial or admission letter`),
    ...(candidate?.certificates || []).filter((c) => certificationNeedsProof(c) && !c.proofUrl)
      .map((c) => `${c.name} (in progress) - proof that it is under way`)
  ];
}

// --- O-Level and A-Level --------------------------------------------------------

// How a candidate sat each level (Candidate.oLevelSystem/aLevelSystem; none
// is UNEB, as everyone was before). Only UNEB results are compared with a
// vacancy's required grades; others are left to HR. NotSat: no results.
export const O_LEVEL_GRADES = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
export const A_LEVEL_GRADES = ['A', 'B', 'C', 'D', 'E', 'O', 'F'];
export const EXAM_SYSTEMS = {
  OLevel: {
    UNEB: { label: 'UNEB UCE (grades 1 to 9)', grades: O_LEVEL_GRADES },
    UNEBNew: { label: 'UNEB UCE, new curriculum (grades A to E)', grades: ['A', 'B', 'C', 'D', 'E'] },
    Cambridge: { label: 'Cambridge IGCSE or GCSE', grades: ['A*', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'U'] },
    KCSE: { label: 'Kenya KCSE', grades: ['A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D+', 'D', 'D-', 'E'] },
    Other: { label: 'Another examination', grades: null },
    NotSat: { label: 'I did not sit O-Level', grades: [] }
  },
  ALevel: {
    UNEB: { label: 'UNEB UACE (grades A to F)', grades: A_LEVEL_GRADES },
    Cambridge: { label: 'Cambridge International A-Level', grades: ['A*', 'A', 'B', 'C', 'D', 'E', 'U'] },
    Other: { label: 'Another examination', grades: null },
    NotSat: { label: 'I did not sit A-Level', grades: [] }
  }
};
export const SECONDARY_LEVELS = ['OLevel', 'ALevel'];
export const systemOf = (candidate, level) => (level === 'OLevel' ? candidate?.oLevelSystem : candidate?.aLevelSystem) || 'UNEB';
// The problem with a grade for that level and system, or null. Another
// examination's grade is typed: up to 10 characters.
export function examGradeError(level, system, grade) {
  const def = EXAM_SYSTEMS[level]?.[system || 'UNEB'];
  if (!def) return 'Choose how you sat the examination';
  if (system === 'NotSat') return `You said you did not sit ${level === 'OLevel' ? 'O-Level' : 'A-Level'}`;
  const value = typeof grade === 'string' ? grade.trim() : '';
  if (!value) return 'Grade is required';
  if (def.grades === null) return value.length > 10 ? 'Grade must be 10 characters or fewer' : null;
  return def.grades.includes(value) ? null : `Grade must be one of: ${def.grades.join(', ')}`;
}
