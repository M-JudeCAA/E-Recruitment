-- Audit & QA read-only accounts (UAT, 8 Dec 2026).
-- AlterTable
ALTER TABLE `StaffUser` ADD COLUMN `auditAccessExpiresAt` DATETIME(3) NULL,
    ADD COLUMN `isAuditor` BOOLEAN NOT NULL DEFAULT false;

