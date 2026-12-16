-- AlterTable
ALTER TABLE `Application` MODIFY `committeeBand` ENUM('Unanimous', 'Majority', 'Disputed', 'NotQualified', 'Passed', 'Failed') NULL;
