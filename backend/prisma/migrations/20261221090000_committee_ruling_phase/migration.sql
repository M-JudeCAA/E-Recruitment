-- The joint review in two phases (16 Dec 2026): members, the chair included,
-- change their votes in the discussion; the chair then ends it
-- (rulingStartedAt) and rules on what is still split. A ruling withdrawn by
-- the chair is kept in withdrawnRulings for the record and the report.
-- Exercises already at the joint review stay in the discussion; rulings they
-- have stand.
ALTER TABLE `ShortlistExercise`
  ADD COLUMN `rulingStartedAt` DATETIME(3) NULL,
  ADD COLUMN `rulingStartedBy` VARCHAR(191) NULL,
  ADD COLUMN `withdrawnRulings` JSON NULL;

-- A daily reminder to each member with something waiting for them
-- (scripts/sendCommitteeReminders.js): when they were last reminded.
ALTER TABLE `ShortlistMember` ADD COLUMN `remindedAt` DATETIME(3) NULL;
