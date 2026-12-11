-- A panel review, once started (totals more than 15 apart), lasts until the chair confirms it.
ALTER TABLE `InterviewRound` ADD COLUMN `panelReviewRequiredAt` DATETIME(3) NULL;
