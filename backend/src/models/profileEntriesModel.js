const prisma = require('../config/db');

module.exports = {
  createWorkExperience: (data) => prisma.workExperience.create({ data }),
  createEducation: (data) => prisma.education.create({ data }),
  createCertificate: (data) => prisma.certificate.create({ data }),
  createExamGrade: (data) => prisma.examGrade.create({ data }),
  createTraining: (data) => prisma.training.create({ data }),
  // Read back before a create/update so the controller can dedupe against
  // what's already on file (see entryDedup.js) - small, unpaginated lists
  // scoped to one candidate, so a plain findMany is fine here.
  findEducationForCandidate: (candidateId) => prisma.education.findMany({ where: { candidateId } }),
  findWorkExperienceForCandidate: (candidateId) => prisma.workExperience.findMany({ where: { candidateId } }),
  findCertificatesForCandidate: (candidateId) => prisma.certificate.findMany({ where: { candidateId } }),
  findExamGradesForCandidate: (candidateId) => prisma.examGrade.findMany({ where: { candidateId } }),
  findTrainingsForCandidate: (candidateId) => prisma.training.findMany({ where: { candidateId } }),
  // One entry of the candidate's own (null if it isn't theirs) - for its proof file.
  findEducationEntry: (id, candidateId) => prisma.education.findFirst({ where: { id, candidateId } }),
  findCertificateEntry: (id, candidateId) => prisma.certificate.findFirst({ where: { id, candidateId } }),
  findTrainingEntry: (id, candidateId) => prisma.training.findFirst({ where: { id, candidateId } }),
  setEducationProof: (id, candidateId, data) => prisma.education.updateMany({ where: { id, candidateId }, data }),
  setCertificateProof: (id, candidateId, data) => prisma.certificate.updateMany({ where: { id, candidateId }, data }),
  setTrainingProof: (id, candidateId, data) => prisma.training.updateMany({ where: { id, candidateId }, data }),
  // Scoped to candidateId (same pattern as candidateNotificationModel.markRead)
  // so one candidate can't edit or delete another's entry by guessing an id.
  updateEducation: (id, candidateId, data) => prisma.education.updateMany({ where: { id, candidateId }, data }),
  deleteEducation: (id, candidateId) => prisma.education.deleteMany({ where: { id, candidateId } }),
  updateWorkExperience: (id, candidateId, data) => prisma.workExperience.updateMany({ where: { id, candidateId }, data }),
  deleteWorkExperience: (id, candidateId) => prisma.workExperience.deleteMany({ where: { id, candidateId } }),
  updateCertificate: (id, candidateId, data) => prisma.certificate.updateMany({ where: { id, candidateId }, data }),
  deleteCertificate: (id, candidateId) => prisma.certificate.deleteMany({ where: { id, candidateId } }),
  updateExamGrade: (id, candidateId, data) => prisma.examGrade.updateMany({ where: { id, candidateId }, data }),
  deleteExamGrade: (id, candidateId) => prisma.examGrade.deleteMany({ where: { id, candidateId } }),
  updateTraining: (id, candidateId, data) => prisma.training.updateMany({ where: { id, candidateId }, data }),
  deleteTraining: (id, candidateId) => prisma.training.deleteMany({ where: { id, candidateId } })
};
