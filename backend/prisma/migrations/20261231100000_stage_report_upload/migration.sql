-- The director's remarks (31 Dec 2026): a report can be attached to a cut-off
-- stage (the examiner's or the medical board's), beside the one the system
-- generates.
ALTER TABLE `SelectionStage`
  ADD COLUMN `reportUrl` VARCHAR(191) NULL,
  ADD COLUMN `reportName` VARCHAR(191) NULL,
  ADD COLUMN `reportUploadedAt` DATETIME(3) NULL,
  ADD COLUMN `reportUploadedById` INTEGER NULL;
