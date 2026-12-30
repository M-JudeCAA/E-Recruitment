const prisma = require('../config/db');
const { RECORD_ORDER } = require('../utils/recordOrder');

module.exports = {
  findByEmail: (email) => prisma.candidate.findUnique({ where: { email } }),
  findByEntraObjectId: (entraObjectId) => prisma.candidate.findUnique({ where: { entraObjectId } }),
  // nationalId is @unique (schema.prisma) - used to give a clear,
  // immediate error at registration time rather than letting a duplicate
  // only surface later as a raw constraint violation.
  findByNationalId: (nationalId) => prisma.candidate.findUnique({ where: { nationalId } }),
  // Any account already using this phone number (utils/phoneKey.js).
  findByPhoneKey: (phoneKey) => prisma.candidate.findFirst({ where: { phoneKey }, select: { id: true } }),
  findById: (id, include) => prisma.candidate.findUnique({ where: { id }, include }),
  // What every candidate request re-checks (middleware/auth.js requireCandidate).
  findAuthState: (id) => prisma.candidate.findUnique({
    where: { id },
    select: { id: true, candidateType: true, purgedAt: true, tokenVersion: true }
  }),
  create: (data) => prisma.candidate.create({ data }),
  update: (id, data) => prisma.candidate.update({ where: { id }, data }),
  // Marks the profile complete only if nobody has yet - true for the one call that did.
  markProfileCompleted: async (id) => (await prisma.candidate.updateMany({ where: { id, profileCompletedAt: null }, data: { profileCompletedAt: new Date() } })).count === 1,
  // internalProfile is included alongside education/workExperience so this
  // one query can back isProfileComplete() (which needs all three) as well
  // as screening - not just the two fields screening itself reads.
  // examGrades added for screeningService.evaluateExamGrades - dateOfBirth/
  // flyingHours need no include, they're plain scalars on Candidate itself.
  findByIdWithRecords: (id) => prisma.candidate.findUnique({
    where: { id },
    include: { education: RECORD_ORDER.education, workExperience: RECORD_ORDER.workExperience, internalProfile: true, examGrades: true, certificates: true }
  }),
  // Mirrors applicationModel.findOwnedByCandidate's role in
  // fileController.serve - lets a candidate be authorized to view their
  // own profile photo, which (unlike a cvUrl/coverLetterUrl) isn't
  // attached to any Application row.
  findOwnedByCandidate: (candidateId, url) => prisma.candidate.findFirst({ where: { id: candidateId, photoUrl: url } }),
  // The candidate whose profile entry (a qualification, certification or
  // training) carries this proof file, or null.
  findProofOwner: (url) => prisma.candidate.findFirst({
    where: { OR: [{ education: { some: { proofUrl: url } } }, { certificates: { some: { proofUrl: url } } }, { trainings: { some: { proofUrl: url } } }] },
    select: { id: true }
  })
};
