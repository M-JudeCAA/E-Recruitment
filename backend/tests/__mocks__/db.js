const mockDb = {
  application: { findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn(), findFirst: jest.fn(), create: jest.fn(), count: jest.fn(), delete: jest.fn() },
  applicationDocument: { create: jest.fn(), findUnique: jest.fn(), findMany: jest.fn(), count: jest.fn(), delete: jest.fn() },
  shortlistExercise: { findUnique: jest.fn(), findFirst: jest.fn(), create: jest.fn(), update: jest.fn(), updateMany: jest.fn(), findMany: jest.fn(), count: jest.fn() },
  shortlistMember: { findUnique: jest.fn(), findMany: jest.fn(() => Promise.resolve([])), create: jest.fn(), update: jest.fn(), updateMany: jest.fn(), delete: jest.fn() },
  shortlistAssignment: { findMany: jest.fn(), findUnique: jest.fn(), findFirst: jest.fn(), createMany: jest.fn(), update: jest.fn(), updateMany: jest.fn(), count: jest.fn() },
  shortlistRating: { upsert: jest.fn(), deleteMany: jest.fn(), update: jest.fn() },
  shortlistRatingChange: { create: jest.fn(), findMany: jest.fn() },
  shortlistDecision: { upsert: jest.fn(), deleteMany: jest.fn() },
  vacancy: { findUnique: jest.fn(), findFirst: jest.fn(), update: jest.fn(), updateMany: jest.fn(), create: jest.fn(), findMany: jest.fn(), count: jest.fn() },
  offer: { update: jest.fn(), updateMany: jest.fn(), count: jest.fn(), create: jest.fn(), findUnique: jest.fn(), findMany: jest.fn(), groupBy: jest.fn() },
  workExperience: { findMany: jest.fn() },
  education: { findMany: jest.fn(), findFirst: jest.fn(), create: jest.fn(), updateMany: jest.fn(), deleteMany: jest.fn() },
  certificate: { findMany: jest.fn(), findFirst: jest.fn(), create: jest.fn(), updateMany: jest.fn(), deleteMany: jest.fn() },
  training: { findMany: jest.fn(), findFirst: jest.fn(), create: jest.fn(), updateMany: jest.fn(), deleteMany: jest.fn() },
  examGrade: { findMany: jest.fn(), create: jest.fn(), updateMany: jest.fn(), deleteMany: jest.fn() },
  auditLog: { create: jest.fn(), findMany: jest.fn(), count: jest.fn(), updateMany: jest.fn() },
  jobRefSequence: { findUnique: jest.fn() },
  vacancyDraft: { findMany: jest.fn(), findFirst: jest.fn(), create: jest.fn(), updateMany: jest.fn(), deleteMany: jest.fn() },
  candidate: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn(), create: jest.fn() },
  internalProfile: { findUnique: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  panelMember: { create: jest.fn(), createMany: jest.fn(), findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn(), delete: jest.fn() },
  interviewRound: { create: jest.fn(), findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn(), count: jest.fn() },
  excoShortlistApproval: { create: jest.fn(), findMany: jest.fn(), findFirst: jest.fn(), count: jest.fn() },
  selectionStage: { findMany: jest.fn(() => Promise.resolve([])), findFirst: jest.fn(() => Promise.resolve(null)), findUnique: jest.fn(), count: jest.fn(() => Promise.resolve(0)), create: jest.fn(), update: jest.fn(), updateMany: jest.fn(), delete: jest.fn() },
  selectionStageAssessor: { findUnique: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn(), updateMany: jest.fn(), delete: jest.fn() },
  seatHandover: { findMany: jest.fn(), findFirst: jest.fn(), findUnique: jest.fn(), create: jest.fn(), updateMany: jest.fn() },
  selectionStageResult: { findMany: jest.fn(), findUnique: jest.fn(), createMany: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  selectionStageMark: { findMany: jest.fn(), upsert: jest.fn(), updateMany: jest.fn(), deleteMany: jest.fn() },
  excoDecision: { create: jest.fn(), findMany: jest.fn(), findFirst: jest.fn(), findUnique: jest.fn(), updateMany: jest.fn() },
  exerciseReport: { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  reportSignature: { create: jest.fn(), findFirst: jest.fn() },
  interviewPanel: { findUnique: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  interviewPanelist: { findUnique: jest.fn(), findMany: jest.fn(() => Promise.resolve([])), create: jest.fn(), update: jest.fn(), updateMany: jest.fn(), delete: jest.fn() },
  interviewScore: { findUnique: jest.fn(), upsert: jest.fn(), update: jest.fn(), updateMany: jest.fn(), deleteMany: jest.fn() },
  interviewScoreChange: { createMany: jest.fn(), updateMany: jest.fn() },
  vacancyAdvertEvidence: { count: jest.fn(), createMany: jest.fn() },
  requisitionSignedCopyChange: { create: jest.fn(), findMany: jest.fn() },
  documentTemplate: { findUnique: jest.fn(), findMany: jest.fn(), upsert: jest.fn(), deleteMany: jest.fn() },
  setting: { findUnique: jest.fn(), findMany: jest.fn(), upsert: jest.fn() },
  dataSubjectRequest: { create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
  dataPurgeLog: { create: jest.fn(), findMany: jest.fn() },
  candidateTag: { findMany: jest.fn(), findFirst: jest.fn(), findUnique: jest.fn(), create: jest.fn(), delete: jest.fn() },
  candidateTagging: { findMany: jest.fn(), upsert: jest.fn(), deleteMany: jest.fn() },
  applicantSurvey: { findMany: jest.fn(), findUnique: jest.fn(), create: jest.fn(), updateMany: jest.fn(), deleteMany: jest.fn() },
  bulkEmail: { create: jest.fn(), findMany: jest.fn() },
  bulkEmailRecipient: { updateMany: jest.fn() },
  hire: { findUnique: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn(), count: jest.fn(), deleteMany: jest.fn() },
  position: { create: jest.fn(), findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn(), delete: jest.fn() },
  department: { create: jest.fn(), findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn(), count: jest.fn(), delete: jest.fn() },
  orgImport: { create: jest.fn(), findUnique: jest.fn() },
  directorate: { create: jest.fn(), findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn(), delete: jest.fn() },
  staffUser: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn(), count: jest.fn() },
  delegation: { create: jest.fn(), findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn() },
  delegationUsage: { create: jest.fn(), findMany: jest.fn() },
  slaPolicy: { findUnique: jest.fn(), upsert: jest.fn(), findMany: jest.fn() },
  taskEscalation: { create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), updateMany: jest.fn(), count: jest.fn() },
  notification: { create: jest.fn(), findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn(), findFirst: jest.fn() },
  candidateNotification: { create: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
  systemHealth: { findMany: jest.fn(), upsert: jest.fn(), updateMany: jest.fn() },
  verificationToken: { deleteMany: jest.fn(), create: jest.fn(), findUnique: jest.fn(), findFirst: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  pendingCandidateRegistration: { create: jest.fn(), findUnique: jest.fn(), delete: jest.fn() },
  dataAccessLog: { create: jest.fn(), findMany: jest.fn(), count: jest.fn(), deleteMany: jest.fn() },
  activityLog: { create: jest.fn(), findMany: jest.fn(), count: jest.fn(), deleteMany: jest.fn(), updateMany: jest.fn() }
};

// Self-referencing so `tx.offer.updateMany(...)` etc. inside a
// `prisma.$transaction(async (tx) => ...)` callback hit the exact same
// jest.fn()s as `prisma.offer.updateMany(...)` would directly - tests set
// expectations on the plain mockDb.<model> methods either way. Supports
// both the interactive (callback) and batch (array of promises) forms.
mockDb.$transaction = jest.fn((arg) => (typeof arg === 'function' ? arg(mockDb) : Promise.all(arg)));

// Raw SQL - used for the vacancy row lock (SELECT ... FOR UPDATE) in
// workflowService.acceptOfferTransactionally.
mockDb.$queryRaw = jest.fn();

// Raw SQL writes - the job reference counter upsert in
// vacancyModel.createWithJobRef.
mockDb.$executeRaw = jest.fn();

module.exports = mockDb;
