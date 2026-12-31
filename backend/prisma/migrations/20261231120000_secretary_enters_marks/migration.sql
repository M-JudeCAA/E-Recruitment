-- The director's remarks (31 Dec 2026): panelists score the oral interview on
-- paper; the secretary enters each panelist's marks, and each panelist looks
-- over the marks entered for them and confirms them before the panel closes.
ALTER TABLE `InterviewScore`
  ADD COLUMN `enteredBy` VARCHAR(191) NULL,
  ADD COLUMN `enteredAt` DATETIME(3) NULL;
ALTER TABLE `InterviewPanelist`
  ADD COLUMN `marksConfirmedAt` DATETIME(3) NULL,
  ADD COLUMN `marksQuery` TEXT NULL,
  ADD COLUMN `marksQueriedAt` DATETIME(3) NULL;
