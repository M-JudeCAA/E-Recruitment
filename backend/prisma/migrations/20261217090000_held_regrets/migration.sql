-- Unsuccessful candidates are told once the vacancy is filled or its recruitment
-- ends (UAT, 14 Dec 2026): when the rejection's thank-you is being held.
ALTER TABLE `Application` ADD COLUMN `regretHeldAt` DATETIME(3) NULL;
