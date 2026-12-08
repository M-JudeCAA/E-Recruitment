-- Interview scoring in the system (8 Dec 2026): a vacancy's interview panel,
-- approved by the DHRA, scores each candidate on a score sheet through
-- private links; closing it writes the results onto the interview rounds.
-- ReserveListLapsed: the reserve list's retention (scripts/expireReservePool.js).

-- AlterTable
ALTER TABLE `InterviewRound` ADD COLUMN `competencyRecordedAt` DATETIME(3) NULL,
    ADD COLUMN `competencyRecordedById` INTEGER NULL,
    ADD COLUMN `competencyScore` DOUBLE NULL,
    ADD COLUMN `competencySheetName` VARCHAR(191) NULL,
    ADD COLUMN `competencySheetUrl` VARCHAR(191) NULL,
    ADD COLUMN `oralScore` DOUBLE NULL,
    ADD COLUMN `panelId` INTEGER NULL,
    ADD COLUMN `panelReviewNote` TEXT NULL,
    ADD COLUMN `panelReviewedAt` DATETIME(3) NULL,
    ADD COLUMN `panelReviewedBy` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `SlaPolicy` MODIFY `taskType` ENUM('VacancyApproval', 'DepartmentApproval', 'OfferApproval', 'DirectorateApproval', 'PositionApproval', 'CommitteeNominationSubmitted', 'CommitteeNominationDecided', 'InterviewPanelSubmitted', 'InterviewPanelDecided', 'ReserveListLapsed', 'VacancyDeadlinePassed', 'NewApplicationSubmitted', 'OfferDeclined', 'VacancyFilledWithOpenOffers', 'SystemHealthAlert', 'InterviewRescheduleRequested', 'InterviewReadyToFinalize', 'InterviewScoresOverdue', 'InterviewResultsOverdue', 'MeritListProposed', 'OfferReturned', 'OfferExpired', 'InterviewSessionNotStarted', 'DataErasureRequested', 'VacancyReturned', 'VacancyRejected', 'StaffApplicantConflict', 'ApplicationWithdrawn', 'ShortlistProposed', 'PendingApprovalsDigest', 'StaffGroupSyncFailed', 'ApprovalGiven') NOT NULL;

-- AlterTable
ALTER TABLE `TaskEscalation` MODIFY `taskType` ENUM('VacancyApproval', 'DepartmentApproval', 'OfferApproval', 'DirectorateApproval', 'PositionApproval', 'CommitteeNominationSubmitted', 'CommitteeNominationDecided', 'InterviewPanelSubmitted', 'InterviewPanelDecided', 'ReserveListLapsed', 'VacancyDeadlinePassed', 'NewApplicationSubmitted', 'OfferDeclined', 'VacancyFilledWithOpenOffers', 'SystemHealthAlert', 'InterviewRescheduleRequested', 'InterviewReadyToFinalize', 'InterviewScoresOverdue', 'InterviewResultsOverdue', 'MeritListProposed', 'OfferReturned', 'OfferExpired', 'InterviewSessionNotStarted', 'DataErasureRequested', 'VacancyReturned', 'VacancyRejected', 'StaffApplicantConflict', 'ApplicationWithdrawn', 'ShortlistProposed', 'PendingApprovalsDigest', 'StaffGroupSyncFailed', 'ApprovalGiven') NOT NULL;

-- AlterTable
ALTER TABLE `Notification` MODIFY `taskType` ENUM('VacancyApproval', 'DepartmentApproval', 'OfferApproval', 'DirectorateApproval', 'PositionApproval', 'CommitteeNominationSubmitted', 'CommitteeNominationDecided', 'InterviewPanelSubmitted', 'InterviewPanelDecided', 'ReserveListLapsed', 'VacancyDeadlinePassed', 'NewApplicationSubmitted', 'OfferDeclined', 'VacancyFilledWithOpenOffers', 'SystemHealthAlert', 'InterviewRescheduleRequested', 'InterviewReadyToFinalize', 'InterviewScoresOverdue', 'InterviewResultsOverdue', 'MeritListProposed', 'OfferReturned', 'OfferExpired', 'InterviewSessionNotStarted', 'DataErasureRequested', 'VacancyReturned', 'VacancyRejected', 'StaffApplicantConflict', 'ApplicationWithdrawn', 'ShortlistProposed', 'PendingApprovalsDigest', 'StaffGroupSyncFailed', 'ApprovalGiven') NOT NULL;

-- CreateTable
CREATE TABLE `InterviewPanel` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `vacancyId` INTEGER NOT NULL,
    `status` ENUM('Setup', 'Scoring', 'Closed') NOT NULL DEFAULT 'Setup',
    `criteria` JSON NOT NULL,
    `competencyWeight` INTEGER NOT NULL DEFAULT 30,
    `nominationStatus` ENUM('Draft', 'Submitted', 'Approved', 'Returned') NOT NULL DEFAULT 'Draft',
    `nominationSubmittedAt` DATETIME(3) NULL,
    `nominationSubmittedById` INTEGER NULL,
    `nominationDecidedAt` DATETIME(3) NULL,
    `nominationDecidedById` INTEGER NULL,
    `nominationReturnReason` TEXT NULL,
    `accessExpiresAt` DATETIME(3) NULL,
    `createdById` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `scoringOpenedAt` DATETIME(3) NULL,
    `scoringOpenedById` INTEGER NULL,
    `closedAt` DATETIME(3) NULL,
    `closedById` INTEGER NULL,
    `excoDocumentUrl` VARCHAR(191) NULL,
    `excoDocumentName` VARCHAR(191) NULL,
    `excoDocumentHash` VARCHAR(64) NULL,
    `excoReference` VARCHAR(191) NULL,
    `excoApprovedOn` DATETIME(3) NULL,
    `excoUploadedAt` DATETIME(3) NULL,
    `excoUploadedById` INTEGER NULL,

    UNIQUE INDEX `InterviewPanel_vacancyId_key`(`vacancyId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `InterviewPanelist` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `panelId` INTEGER NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `email` VARCHAR(191) NOT NULL,
    `title` VARCHAR(191) NULL,
    `isChair` BOOLEAN NOT NULL DEFAULT false,
    `isSecretary` BOOLEAN NOT NULL DEFAULT false,
    `externalReason` TEXT NULL,
    `token` VARCHAR(191) NOT NULL,
    `codeHash` VARCHAR(191) NULL,
    `codeExpiresAt` DATETIME(3) NULL,
    `codeAttempts` INTEGER NOT NULL DEFAULT 0,
    `codeSentAt` DATETIME(3) NULL,
    `verifiedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `InterviewPanelist_token_key`(`token`),
    UNIQUE INDEX `InterviewPanelist_panelId_email_key`(`panelId`, `email`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `InterviewScore` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `panelistId` INTEGER NOT NULL,
    `interviewRoundId` INTEGER NOT NULL,
    `marks` JSON NOT NULL,
    `comments` JSON NULL,
    `comment` TEXT NULL,
    `conflictAt` DATETIME(3) NULL,
    `conflictReason` TEXT NULL,
    `submittedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `InterviewScore_interviewRoundId_idx`(`interviewRoundId`),
    UNIQUE INDEX `InterviewScore_panelistId_interviewRoundId_key`(`panelistId`, `interviewRoundId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `InterviewScoreChange` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `scoreId` INTEGER NOT NULL,
    `criterionId` VARCHAR(191) NOT NULL,
    `fromValue` DOUBLE NULL,
    `toValue` DOUBLE NOT NULL,
    `reason` TEXT NOT NULL,
    `panelistName` VARCHAR(191) NOT NULL,
    `changedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `InterviewScoreChange_scoreId_idx`(`scoreId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `InterviewRound_panelId_idx` ON `InterviewRound`(`panelId`);

-- AddForeignKey
ALTER TABLE `InterviewRound` ADD CONSTRAINT `InterviewRound_panelId_fkey` FOREIGN KEY (`panelId`) REFERENCES `InterviewPanel`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `InterviewPanel` ADD CONSTRAINT `InterviewPanel_vacancyId_fkey` FOREIGN KEY (`vacancyId`) REFERENCES `Vacancy`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `InterviewPanelist` ADD CONSTRAINT `InterviewPanelist_panelId_fkey` FOREIGN KEY (`panelId`) REFERENCES `InterviewPanel`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `InterviewScore` ADD CONSTRAINT `InterviewScore_panelistId_fkey` FOREIGN KEY (`panelistId`) REFERENCES `InterviewPanelist`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `InterviewScore` ADD CONSTRAINT `InterviewScore_interviewRoundId_fkey` FOREIGN KEY (`interviewRoundId`) REFERENCES `InterviewRound`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `InterviewScoreChange` ADD CONSTRAINT `InterviewScoreChange_scoreId_fkey` FOREIGN KEY (`scoreId`) REFERENCES `InterviewScore`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

