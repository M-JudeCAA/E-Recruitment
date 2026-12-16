-- EXCO's decisions on the shortlisting and interview reports (UAT, 8 Dec 2026).
-- AlterTable
ALTER TABLE `InterviewPanel` ADD COLUMN `reopenReason` TEXT NULL,
    ADD COLUMN `reopenedAt` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `SlaPolicy` MODIFY `taskType` ENUM('VacancyApproval', 'DepartmentApproval', 'OfferApproval', 'DirectorateApproval', 'PositionApproval', 'CommitteeNominationSubmitted', 'CommitteeNominationDecided', 'InterviewPanelSubmitted', 'InterviewPanelDecided', 'ReserveListLapsed', 'ExcoDecisionRecorded', 'VacancyDeadlinePassed', 'NewApplicationSubmitted', 'OfferDeclined', 'VacancyFilledWithOpenOffers', 'SystemHealthAlert', 'InterviewRescheduleRequested', 'InterviewReadyToFinalize', 'InterviewScoresOverdue', 'InterviewResultsOverdue', 'MeritListProposed', 'OfferReturned', 'OfferExpired', 'InterviewSessionNotStarted', 'DataErasureRequested', 'VacancyReturned', 'VacancyRejected', 'StaffApplicantConflict', 'ApplicationWithdrawn', 'ShortlistProposed', 'PendingApprovalsDigest', 'StaffGroupSyncFailed', 'ApprovalGiven') NOT NULL;

-- AlterTable
ALTER TABLE `TaskEscalation` MODIFY `taskType` ENUM('VacancyApproval', 'DepartmentApproval', 'OfferApproval', 'DirectorateApproval', 'PositionApproval', 'CommitteeNominationSubmitted', 'CommitteeNominationDecided', 'InterviewPanelSubmitted', 'InterviewPanelDecided', 'ReserveListLapsed', 'ExcoDecisionRecorded', 'VacancyDeadlinePassed', 'NewApplicationSubmitted', 'OfferDeclined', 'VacancyFilledWithOpenOffers', 'SystemHealthAlert', 'InterviewRescheduleRequested', 'InterviewReadyToFinalize', 'InterviewScoresOverdue', 'InterviewResultsOverdue', 'MeritListProposed', 'OfferReturned', 'OfferExpired', 'InterviewSessionNotStarted', 'DataErasureRequested', 'VacancyReturned', 'VacancyRejected', 'StaffApplicantConflict', 'ApplicationWithdrawn', 'ShortlistProposed', 'PendingApprovalsDigest', 'StaffGroupSyncFailed', 'ApprovalGiven') NOT NULL;

-- AlterTable
ALTER TABLE `Notification` MODIFY `taskType` ENUM('VacancyApproval', 'DepartmentApproval', 'OfferApproval', 'DirectorateApproval', 'PositionApproval', 'CommitteeNominationSubmitted', 'CommitteeNominationDecided', 'InterviewPanelSubmitted', 'InterviewPanelDecided', 'ReserveListLapsed', 'ExcoDecisionRecorded', 'VacancyDeadlinePassed', 'NewApplicationSubmitted', 'OfferDeclined', 'VacancyFilledWithOpenOffers', 'SystemHealthAlert', 'InterviewRescheduleRequested', 'InterviewReadyToFinalize', 'InterviewScoresOverdue', 'InterviewResultsOverdue', 'MeritListProposed', 'OfferReturned', 'OfferExpired', 'InterviewSessionNotStarted', 'DataErasureRequested', 'VacancyReturned', 'VacancyRejected', 'StaffApplicantConflict', 'ApplicationWithdrawn', 'ShortlistProposed', 'PendingApprovalsDigest', 'StaffGroupSyncFailed', 'ApprovalGiven') NOT NULL;

-- CreateTable
CREATE TABLE `ExcoDecision` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `vacancyId` INTEGER NOT NULL,
    `report` ENUM('Shortlisting', 'Interview') NOT NULL,
    `decision` ENUM('Approved', 'ApprovedWithChanges', 'Rejected') NOT NULL,
    `excoReference` VARCHAR(191) NULL,
    `decidedOn` DATETIME(3) NULL,
    `comments` TEXT NULL,
    `changes` JSON NULL,
    `nextStep` VARCHAR(40) NULL,
    `documentUrl` VARCHAR(191) NOT NULL,
    `documentName` VARCHAR(191) NOT NULL,
    `documentHash` VARCHAR(64) NOT NULL,
    `excoShortlistApprovalId` INTEGER NULL,
    `recordedById` INTEGER NOT NULL,
    `recordedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ExcoDecision_vacancyId_report_idx`(`vacancyId`, `report`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ExcoDecision` ADD CONSTRAINT `ExcoDecision_vacancyId_fkey` FOREIGN KEY (`vacancyId`) REFERENCES `Vacancy`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

