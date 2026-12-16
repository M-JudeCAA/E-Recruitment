-- Reports signed electronically, and EXCO decisions with two attachments
-- (17 Dec 2026).
--
-- The report the system writes when a shortlisting exercise, interview panel
-- or cut-off stage closes, frozen as it stood, and each member's signature.
CREATE TABLE `ExerciseReport` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `vacancyId` INTEGER NOT NULL,
  `kind` ENUM('Shortlisting', 'Interview', 'Stage') NOT NULL,
  `sourceId` INTEGER NOT NULL,
  `version` INTEGER NOT NULL,
  `title` VARCHAR(191) NOT NULL,
  `html` LONGTEXT NOT NULL,
  `hash` VARCHAR(64) NOT NULL,
  `signers` JSON NOT NULL,
  `frozenAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `supersededAt` DATETIME(3) NULL,
  `remindedOn` VARCHAR(10) NULL,
  UNIQUE INDEX `ExerciseReport_kind_sourceId_version_key`(`kind`, `sourceId`, `version`),
  INDEX `ExerciseReport_vacancyId_idx`(`vacancyId`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `ReportSignature` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `reportId` INTEGER NOT NULL,
  `signerKey` VARCHAR(40) NOT NULL,
  `name` VARCHAR(191) NOT NULL,
  `role` VARCHAR(60) NOT NULL,
  `method` VARCHAR(40) NOT NULL,
  `ipAddress` VARCHAR(64) NULL,
  `signedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE INDEX `ReportSignature_reportId_signerKey_key`(`reportId`, `signerKey`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `ReportSignature` ADD CONSTRAINT `ReportSignature_reportId_fkey`
  FOREIGN KEY (`reportId`) REFERENCES `ExerciseReport`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- An EXCO decision: the final report HR sent (required from now) and EXCO's
-- minute (optional when recorded, needed before the vacancy closes). The one
-- signed copy decisions had before stays in document*, shown as the minute.
ALTER TABLE `ExcoDecision`
  MODIFY `documentUrl` VARCHAR(191) NULL,
  MODIFY `documentName` VARCHAR(191) NULL,
  MODIFY `documentHash` VARCHAR(64) NULL,
  ADD COLUMN `minuteAddedAt` DATETIME(3) NULL,
  ADD COLUMN `minuteAddedById` INTEGER NULL,
  ADD COLUMN `reportUrl` VARCHAR(191) NULL,
  ADD COLUMN `reportName` VARCHAR(191) NULL,
  ADD COLUMN `reportHash` VARCHAR(64) NULL;
