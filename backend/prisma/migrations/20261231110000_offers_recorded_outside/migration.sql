-- The director's remarks (31 Dec 2026): the offer letter is written, and the
-- candidate answers it, outside the system. HR records the offer as made
-- (with the letter as sent) and the candidate's answer once they have it.
ALTER TABLE `Offer`
  ADD COLUMN `recordedOutside` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `letterUrl` VARCHAR(191) NULL,
  ADD COLUMN `letterName` VARCHAR(191) NULL,
  ADD COLUMN `acceptanceUrl` VARCHAR(191) NULL,
  ADD COLUMN `acceptanceName` VARCHAR(191) NULL;
