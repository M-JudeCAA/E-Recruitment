-- Seat handovers (17 Dec 2026): a committee member, interview panelist or
-- stage assessor hands over their seat to a substitute.
ALTER TABLE `ShortlistMember` ADD COLUMN `replacedAt` DATETIME(3) NULL, ADD COLUMN `replacedById` INTEGER NULL, ADD COLUMN `replacesId` INTEGER NULL;
ALTER TABLE `InterviewPanelist` ADD COLUMN `replacedAt` DATETIME(3) NULL, ADD COLUMN `replacedById` INTEGER NULL, ADD COLUMN `replacesId` INTEGER NULL;
ALTER TABLE `SelectionStageAssessor` ADD COLUMN `replacedAt` DATETIME(3) NULL, ADD COLUMN `replacedById` INTEGER NULL, ADD COLUMN `replacesId` INTEGER NULL;

ALTER TABLE `SlaPolicy` MODIFY `taskType` ENUM('VacancyApproval', 'DepartmentApproval', 'OfferApproval', 'DirectorateApproval', 'PositionApproval', 'CommitteeNominationSubmitted', 'CommitteeNominationDecided', 'InterviewPanelSubmitted', 'InterviewPanelDecided', 'SeatHandoverRequested', 'SeatHandoverDecided', 'ReserveListLapsed', 'ExcoDecisionRecorded', 'VacancyDeadlinePassed', 'NewApplicationSubmitted', 'OfferDeclined', 'OfferAccepted', 'VacancyFilledWithOpenOffers', 'SystemHealthAlert', 'InterviewRescheduleRequested', 'InterviewReadyToFinalize', 'InterviewScoresOverdue', 'InterviewResultsOverdue', 'MeritListProposed', 'OfferReturned', 'OfferExpired', 'InterviewSessionNotStarted', 'DataErasureRequested', 'VacancyReturned', 'VacancyRejected', 'StaffApplicantConflict', 'ApplicationWithdrawn', 'ShortlistProposed', 'ShortlistReadyToSend', 'ShortlistSentToDhra', 'PendingApprovalsDigest', 'StaffGroupSyncFailed', 'ApprovalGiven') NOT NULL;
ALTER TABLE `TaskEscalation` MODIFY `taskType` ENUM('VacancyApproval', 'DepartmentApproval', 'OfferApproval', 'DirectorateApproval', 'PositionApproval', 'CommitteeNominationSubmitted', 'CommitteeNominationDecided', 'InterviewPanelSubmitted', 'InterviewPanelDecided', 'SeatHandoverRequested', 'SeatHandoverDecided', 'ReserveListLapsed', 'ExcoDecisionRecorded', 'VacancyDeadlinePassed', 'NewApplicationSubmitted', 'OfferDeclined', 'OfferAccepted', 'VacancyFilledWithOpenOffers', 'SystemHealthAlert', 'InterviewRescheduleRequested', 'InterviewReadyToFinalize', 'InterviewScoresOverdue', 'InterviewResultsOverdue', 'MeritListProposed', 'OfferReturned', 'OfferExpired', 'InterviewSessionNotStarted', 'DataErasureRequested', 'VacancyReturned', 'VacancyRejected', 'StaffApplicantConflict', 'ApplicationWithdrawn', 'ShortlistProposed', 'ShortlistReadyToSend', 'ShortlistSentToDhra', 'PendingApprovalsDigest', 'StaffGroupSyncFailed', 'ApprovalGiven') NOT NULL;
ALTER TABLE `Notification` MODIFY `taskType` ENUM('VacancyApproval', 'DepartmentApproval', 'OfferApproval', 'DirectorateApproval', 'PositionApproval', 'CommitteeNominationSubmitted', 'CommitteeNominationDecided', 'InterviewPanelSubmitted', 'InterviewPanelDecided', 'SeatHandoverRequested', 'SeatHandoverDecided', 'ReserveListLapsed', 'ExcoDecisionRecorded', 'VacancyDeadlinePassed', 'NewApplicationSubmitted', 'OfferDeclined', 'OfferAccepted', 'VacancyFilledWithOpenOffers', 'SystemHealthAlert', 'InterviewRescheduleRequested', 'InterviewReadyToFinalize', 'InterviewScoresOverdue', 'InterviewResultsOverdue', 'MeritListProposed', 'OfferReturned', 'OfferExpired', 'InterviewSessionNotStarted', 'DataErasureRequested', 'VacancyReturned', 'VacancyRejected', 'StaffApplicantConflict', 'ApplicationWithdrawn', 'ShortlistProposed', 'ShortlistReadyToSend', 'ShortlistSentToDhra', 'PendingApprovalsDigest', 'StaffGroupSyncFailed', 'ApprovalGiven') NOT NULL;

CREATE TABLE `SeatHandover` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `vacancyId` INTEGER NOT NULL,
    `kind` ENUM('Shortlisting', 'Interview', 'Stage') NOT NULL,
    `sourceId` INTEGER NOT NULL,
    `fromId` INTEGER NOT NULL,
    `fromName` VARCHAR(191) NOT NULL,
    `toId` INTEGER NULL,
    `name` VARCHAR(191) NOT NULL,
    `email` VARCHAR(191) NOT NULL,
    `title` VARCHAR(191) NULL,
    `externalReason` TEXT NULL,
    `reason` TEXT NOT NULL,
    `requestedVia` VARCHAR(10) NOT NULL,
    `requestedById` INTEGER NULL,
    `status` ENUM('Pending', 'Approved', 'Rejected', 'Withdrawn') NOT NULL DEFAULT 'Pending',
    `decidedById` INTEGER NULL,
    `decidedAt` DATETIME(3) NULL,
    `decisionReason` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `SeatHandover_vacancyId_idx`(`vacancyId`),
    INDEX `SeatHandover_kind_sourceId_status_idx`(`kind`, `sourceId`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
