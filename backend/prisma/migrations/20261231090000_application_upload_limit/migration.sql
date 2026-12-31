-- The director's remarks (31 Dec 2026): candidates upload academic documents
-- only, with a limit on the total for one application. The size of each file
-- is kept so the total can be counted; files from before are measured on disk.
ALTER TABLE `ApplicationDocument` ADD COLUMN `sizeBytes` INTEGER NULL;
