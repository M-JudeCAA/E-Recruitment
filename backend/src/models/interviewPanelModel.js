const prisma = require('../config/db');
const { RECORD_ORDER } = require('../utils/recordOrder');
const { splitSeats } = require('../utils/seats');

// A vacancy's interview panel - InterviewPanel, InterviewPanelist,
// InterviewScore and InterviewScoreChange - in one model file, since
// nothing uses them apart (see schema.prisma).

const PANELIST_ORDER = [{ isChair: 'desc' }, { isSecretary: 'desc' }, { id: 'asc' }];
// The rounds a panel scores: those attached to it that went ahead or are
// still booked.
const LIVE_ROUND = { status: { in: ['Scheduled', 'Completed'] } };

const ROUND_SELECT = {
  id: true, applicationId: true, roundNumber: true, scheduledDate: true, durationMinutes: true, status: true,
  oralScore: true, score: true, recommendation: true, assessmentMarks: true, competencyScore: true, competencySheetUrl: true, competencySheetName: true,
  competencyRecordedAt: true, panelReviewNote: true, panelReviewedAt: true, panelReviewedBy: true, panelReviewRequiredAt: true, resultsRecordedAt: true,
  scoreSheetUrl: true, scoreSheetName: true,
  application: { select: { id: true, status: true, candidateId: true, candidate: { select: { fullName: true, candidateType: true } } } },
  panelScores: {
    select: {
      id: true, panelistId: true, marks: true, comments: true, comment: true, conflictAt: true, conflictReason: true, submittedAt: true,
      enteredBy: true, enteredAt: true, updatedAt: true,
      changes: { orderBy: { changedAt: 'asc' } }
    }
  }
};

module.exports = {
  LIVE_ROUND,
  // panelists: who holds a seat now; formerPanelists: who handed theirs over (utils/seats.js).
  findByVacancy: async (vacancyId) => splitSeats(await prisma.interviewPanel.findUnique({
    where: { vacancyId },
    include: { panelists: { orderBy: PANELIST_ORDER } }
  }), 'panelists', 'formerPanelists'),
  create: (data) => prisma.interviewPanel.create({ data }),
  update: (id, data) => prisma.interviewPanel.update({ where: { id }, data }),
  // Stage and nomination moves are conditional on what was just read, so two
  // people acting at once can't both move it.
  move: (id, where, data) => prisma.interviewPanel.updateMany({ where: { id, ...where }, data }),

  // --- panelists ---
  findPanelistByToken: async (token) => {
    const panelist = await prisma.interviewPanelist.findUnique({
    where: { token },
    include: {
      panel: {
        include: {
          vacancy: { select: { id: true, jobRef: true, title: true, positionsRequired: true } },
          panelists: { orderBy: PANELIST_ORDER }
        }
      }
    }
    });
    return panelist ? { ...panelist, panel: splitSeats(panelist.panel, 'panelists', 'formerPanelists') } : panelist;
  },
  createPanelist: (data) => prisma.interviewPanelist.create({ data }),
  updatePanelist: (id, data) => prisma.interviewPanelist.update({ where: { id }, data }),
  deletePanelist: (id) => prisma.interviewPanelist.delete({ where: { id } }),
  clearChair: (panelId) => prisma.interviewPanelist.updateMany({ where: { panelId, isChair: true, replacedAt: null }, data: { isChair: false } }),
  clearSecretary: (panelId) => prisma.interviewPanelist.updateMany({ where: { panelId, isSecretary: true, replacedAt: null }, data: { isSecretary: false } }),

  // --- rounds ---
  // Every round the panel scores, with every panelist's marks.
  findRounds: (panelId) => prisma.interviewRound.findMany({
    where: { panelId, ...LIVE_ROUND },
    select: ROUND_SELECT,
    orderBy: [{ scheduledDate: 'asc' }, { id: 'asc' }]
  }),
  findRound: (panelId, roundId) => prisma.interviewRound.findFirst({
    where: { id: roundId, panelId, ...LIVE_ROUND },
    select: ROUND_SELECT
  }),
  // Booked rounds of the vacancy with no results yet and no panel - taken on
  // when scoring opens (or a round is booked while the panel is open).
  attachRounds: (panelId, vacancyId) => prisma.interviewRound.updateMany({
    where: { panelId: null, status: 'Scheduled', resultsRecordedAt: null, application: { vacancyId } },
    data: { panelId }
  }),
  // How many interviews the panel scores.
  countRounds: (panelId) => prisma.interviewRound.count({ where: { panelId, ...LIVE_ROUND } }),
  updateRound: (id, data) => prisma.interviewRound.update({ where: { id }, data }),
  // The panel's review starts once - the first time is kept.

  // --- scores ---
  findScore: (panelistId, interviewRoundId) => prisma.interviewScore.findUnique({
    where: { panelistId_interviewRoundId: { panelistId, interviewRoundId } },
    include: { changes: { orderBy: { changedAt: 'asc' } } }
  }),
  saveScore: (panelistId, interviewRoundId, data) => prisma.interviewScore.upsert({
    where: { panelistId_interviewRoundId: { panelistId, interviewRoundId } },
    create: { panelistId, interviewRoundId, marks: {}, ...data },
    update: data
  }),
  // Submits only a draft not already submitted.
  submitScore: (id, at) => prisma.interviewScore.updateMany({ where: { id, submittedAt: null, conflictAt: null }, data: { submittedAt: at } }),
  // A panelist's change of their own marks at the review, with the history.
  reviseScore: (scoreId, marks, changes) => prisma.$transaction([
    prisma.interviewScore.update({ where: { id: scoreId }, data: { marks } }),
    prisma.interviewScoreChange.createMany({ data: changes.map((c) => ({ scoreId, ...c })) })
  ]),

  // What a panelist sees of a candidate - the profile and documents, no
  // contact details or ID numbers (as for the shortlisting committee).
  findCandidateForPanel: (applicationId) => prisma.application.findUnique({
    where: { id: applicationId },
    select: {
      id: true, vacancyId: true, candidateId: true, whyThisRole: true, coverLetterUrl: true,
      documents: { select: { id: true, category: true, label: true, fileUrl: true, originalName: true }, orderBy: { uploadedAt: 'asc' } },
      candidate: {
        select: {
          fullName: true, candidateType: true, location: true,
          education: RECORD_ORDER.education, workExperience: RECORD_ORDER.workExperience, certificates: RECORD_ORDER.certificates,
          trainings: RECORD_ORDER.trainings
        }
      }
    }
  }),
  // A document of a candidate this panel interviews - the only files a
  // panelist's link opens.
  findRoundOwningFile: (panelId, url) => prisma.interviewRound.findFirst({
    where: {
      panelId, ...LIVE_ROUND,
      OR: [
        // The panelists' signed score sheets the secretary attached (31 Dec 2026).
        { scoreSheetUrl: url },
        { application: {
          OR: [
            { coverLetterUrl: url }, { documents: { some: { fileUrl: url } } },
            { candidate: { OR: [{ education: { some: { proofUrl: url } } }, { certificates: { some: { proofUrl: url } } }, { trainings: { some: { proofUrl: url } } }] } }
          ]
        } }
      ]
    },
    select: { id: true, applicationId: true, application: { select: { vacancyId: true, candidateId: true } } }
  })
};
