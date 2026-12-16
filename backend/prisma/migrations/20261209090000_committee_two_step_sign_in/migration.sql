-- Shortlisting committee members sign in with their link and a one-time
-- code emailed to them (UAT, 3 Dec 2026). Only the code's hash is kept.
ALTER TABLE `ShortlistMember`
    ADD COLUMN `codeHash` VARCHAR(191) NULL,
    ADD COLUMN `codeExpiresAt` DATETIME(3) NULL,
    ADD COLUMN `codeAttempts` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `codeSentAt` DATETIME(3) NULL,
    ADD COLUMN `verifiedAt` DATETIME(3) NULL;
