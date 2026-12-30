-- The director's remarks on the education and certification forms (30 Dec 2026):
-- course name, year started, status and proof of study, class of degree in
-- place of the CGPA, "Other" qualifications; certification number, status and
-- proof; a separate list of other trainings; how O-Level and A-Level were sat;
-- a vacancy's minimum class of degree in place of its minimum CGPA.

-- AlterTable
ALTER TABLE `Vacancy` ADD COLUMN `minimumDegreeClass` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `Candidate` ADD COLUMN `aLevelSystem` VARCHAR(191) NULL,
    ADD COLUMN `oLevelSystem` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `Education` ADD COLUMN `classOfDegree` VARCHAR(191) NULL,
    ADD COLUMN `classOther` VARCHAR(191) NULL,
    ADD COLUMN `proofName` VARCHAR(191) NULL,
    ADD COLUMN `proofUrl` VARCHAR(191) NULL,
    ADD COLUMN `qualificationOther` VARCHAR(191) NULL,
    ADD COLUMN `status` ENUM('Completed', 'Ongoing', 'Discontinued') NULL,
    ADD COLUMN `yearStarted` INTEGER NULL;

-- AlterTable
ALTER TABLE `Certificate` ADD COLUMN `certificationNumber` VARCHAR(191) NULL,
    ADD COLUMN `proofName` VARCHAR(191) NULL,
    ADD COLUMN `proofUrl` VARCHAR(191) NULL,
    ADD COLUMN `status` ENUM('Active', 'InProgress', 'Expired') NULL;

-- CreateTable
CREATE TABLE `Training` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `candidateId` INTEGER NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `provider` VARCHAR(191) NOT NULL,
    `yearStarted` INTEGER NULL,
    `yearCompleted` INTEGER NULL,
    `status` ENUM('Completed', 'Ongoing', 'Discontinued') NULL,
    `duration` VARCHAR(191) NULL,
    `proofUrl` VARCHAR(191) NULL,
    `proofName` VARCHAR(191) NULL,

    INDEX `Training_candidateId_idx`(`candidateId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `Training` ADD CONSTRAINT `Training_candidateId_fkey` FOREIGN KEY (`candidateId`) REFERENCES `Candidate`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


-- A bachelor's CGPA becomes its class, by the standard Ugandan 5-point bands.
UPDATE `Education` SET `classOfDegree` = CASE
    WHEN `cgpa` >= 4.4 THEN 'FirstClass'
    WHEN `cgpa` >= 3.6 THEN 'SecondUpper'
    WHEN `cgpa` >= 2.8 THEN 'SecondLower'
    ELSE 'Pass' END
  WHERE `qualificationLevel` = 'Bachelors' AND `cgpa` >= 2.0 AND `classOfDegree` IS NULL;

-- A vacancy's minimum CGPA becomes the class it stands for.
UPDATE `Vacancy` SET `minimumDegreeClass` = CASE
    WHEN `minimumCGPA` >= 4.4 THEN 'FirstClass'
    WHEN `minimumCGPA` >= 3.6 THEN 'SecondUpper'
    WHEN `minimumCGPA` >= 2.8 THEN 'SecondLower'
    ELSE 'Pass' END
  WHERE `minimumCGPA` > 0 AND `minimumDegreeClass` IS NULL;
