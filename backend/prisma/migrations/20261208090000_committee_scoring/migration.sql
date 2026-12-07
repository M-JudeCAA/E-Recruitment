-- Shortlisting committee scoring 2 (UAT, 3 Dec 2026): essential 70 /
-- desirable 30 by weight, pass mark 70, Met / Not met only, desirable 0-5.
-- Exercises already closed keep scoring 1 and the results they closed with.
ALTER TABLE `ShortlistExercise` ADD COLUMN `scoring` INTEGER NOT NULL DEFAULT 2;
UPDATE `ShortlistExercise` SET `scoring` = 1 WHERE `status` = 'Closed';

-- A member's change to their own vote on a disputed essential criterion at
-- the joint review, with the reason.
CREATE TABLE `ShortlistRatingChange` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `assignmentId` INTEGER NOT NULL,
    `criterionId` VARCHAR(191) NOT NULL,
    `fromValue` INTEGER NULL,
    `toValue` INTEGER NOT NULL,
    `reason` TEXT NOT NULL,
    `memberName` VARCHAR(191) NOT NULL,
    `changedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ShortlistRatingChange_assignmentId_idx`(`assignmentId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `ShortlistRatingChange` ADD CONSTRAINT `ShortlistRatingChange_assignmentId_fkey` FOREIGN KEY (`assignmentId`) REFERENCES `ShortlistAssignment`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
