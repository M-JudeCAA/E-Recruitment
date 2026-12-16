-- Shortlisting committee: the joint review deadline and a secretary;
-- interview panels: a secretary (UAT, 3 Dec 2026).
ALTER TABLE `ShortlistExercise` ADD COLUMN `moderationDeadline` DATETIME(3) NULL;
ALTER TABLE `ShortlistMember` ADD COLUMN `isSecretary` BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE `PanelMember` ADD COLUMN `isSecretary` BOOLEAN NOT NULL DEFAULT false;
