-- The secretary locks the assessment / score sheet before rating or scoring opens (UAT, 14 Dec 2026).
-- Exercises already past Setup count as locked when they opened; those still in Setup start unlocked.
ALTER TABLE `ShortlistExercise` ADD COLUMN `sheetLockedAt` DATETIME(3) NULL, ADD COLUMN `sheetLockedBy` VARCHAR(191) NULL;
ALTER TABLE `InterviewPanel` ADD COLUMN `sheetLockedAt` DATETIME(3) NULL, ADD COLUMN `sheetLockedBy` VARCHAR(191) NULL;
UPDATE `ShortlistExercise` SET `sheetLockedAt` = `ratingOpenedAt` WHERE `status` <> 'Setup';
UPDATE `InterviewPanel` SET `sheetLockedAt` = `scoringOpenedAt` WHERE `status` <> 'Setup';
