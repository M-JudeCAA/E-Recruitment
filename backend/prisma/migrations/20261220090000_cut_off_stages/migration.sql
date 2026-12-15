-- Cut-off stages between EXCO's approval of the interview shortlist and the interviews (15 Dec 2026).
-- AlterTable
ALTER TABLE `CandidateNotification` MODIFY `type` ENUM('ProfileCompleted', 'ApplicationSubmitted', 'ApplicationShortlisted', 'ApplicationRejected', 'InterviewScheduled', 'OfferReceived', 'OfferWithdrawn', 'InterviewRescheduled', 'InterviewCancelled', 'InterviewReminder', 'OfferExpiring', 'OfferExpired', 'DataRequestRefused', 'ApplicationReinstated', 'RecruitmentDiscontinued', 'EmploymentVerified', 'EmploymentDiscrepancy', 'QueuedApplicationNotSubmitted', 'StageInvitation') NOT NULL;

-- AlterTable
ALTER TABLE `ExcoDecision` ADD COLUMN `stageId` INTEGER NULL,
    MODIFY `report` ENUM('Shortlisting', 'Interview', 'Stage') NOT NULL;

-- CreateTable
CREATE TABLE `SelectionStage` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `vacancyId` INTEGER NOT NULL,
    `position` INTEGER NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `kind` ENUM('Scored', 'FitUnfit') NOT NULL DEFAULT 'Scored',
    `recordedBy` ENUM('Panel', 'HR') NOT NULL DEFAULT 'HR',
    `rule` ENUM('PassMark', 'TopN') NULL,
    `passMark` INTEGER NULL,
    `topN` INTEGER NULL,
    `status` ENUM('Setup', 'Recording', 'Closed', 'Decided') NOT NULL DEFAULT 'Setup',
    `scheduledAt` DATETIME(3) NULL,
    `venue` VARCHAR(191) NULL,
    `instructions` TEXT NULL,
    `invitedAt` DATETIME(3) NULL,
    `invitedById` INTEGER NULL,
    `closedAt` DATETIME(3) NULL,
    `closedById` INTEGER NULL,
    `decidedAt` DATETIME(3) NULL,
    `reopenedAt` DATETIME(3) NULL,
    `reopenReason` TEXT NULL,
    `createdById` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `SelectionStage_vacancyId_position_key`(`vacancyId`, `position`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SelectionStageAssessor` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `stageId` INTEGER NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `email` VARCHAR(191) NOT NULL,
    `token` VARCHAR(191) NOT NULL,
    `codeHash` VARCHAR(191) NULL,
    `codeExpiresAt` DATETIME(3) NULL,
    `codeAttempts` INTEGER NOT NULL DEFAULT 0,
    `codeSentAt` DATETIME(3) NULL,
    `verifiedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `SelectionStageAssessor_token_key`(`token`),
    UNIQUE INDEX `SelectionStageAssessor_stageId_email_key`(`stageId`, `email`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SelectionStageResult` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `stageId` INTEGER NOT NULL,
    `applicationId` INTEGER NOT NULL,
    `mark` DOUBLE NULL,
    `fit` BOOLEAN NULL,
    `absent` BOOLEAN NOT NULL DEFAULT false,
    `sheetUrl` VARCHAR(191) NULL,
    `sheetName` VARCHAR(191) NULL,
    `recordedBy` VARCHAR(191) NULL,
    `recordedById` INTEGER NULL,
    `recordedAt` DATETIME(3) NULL,
    `outcome` VARCHAR(10) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `SelectionStageResult_stageId_applicationId_key`(`stageId`, `applicationId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SelectionStageMark` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `stageId` INTEGER NOT NULL,
    `assessorId` INTEGER NOT NULL,
    `applicationId` INTEGER NOT NULL,
    `mark` DOUBLE NULL,
    `fit` BOOLEAN NULL,
    `comment` TEXT NULL,
    `submittedAt` DATETIME(3) NULL,
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `SelectionStageMark_assessorId_applicationId_key`(`assessorId`, `applicationId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `SelectionStage` ADD CONSTRAINT `SelectionStage_vacancyId_fkey` FOREIGN KEY (`vacancyId`) REFERENCES `Vacancy`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SelectionStageAssessor` ADD CONSTRAINT `SelectionStageAssessor_stageId_fkey` FOREIGN KEY (`stageId`) REFERENCES `SelectionStage`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SelectionStageResult` ADD CONSTRAINT `SelectionStageResult_stageId_fkey` FOREIGN KEY (`stageId`) REFERENCES `SelectionStage`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SelectionStageResult` ADD CONSTRAINT `SelectionStageResult_applicationId_fkey` FOREIGN KEY (`applicationId`) REFERENCES `Application`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SelectionStageMark` ADD CONSTRAINT `SelectionStageMark_stageId_fkey` FOREIGN KEY (`stageId`) REFERENCES `SelectionStage`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SelectionStageMark` ADD CONSTRAINT `SelectionStageMark_assessorId_fkey` FOREIGN KEY (`assessorId`) REFERENCES `SelectionStageAssessor`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

