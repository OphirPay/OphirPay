-- CreateEnum
CREATE TYPE "SyncTrigger" AS ENUM ('cron', 'admin');

-- CreateEnum
CREATE TYPE "SyncRunStatus" AS ENUM ('running', 'success', 'error');

-- CreateEnum
CREATE TYPE "CronRunStatus" AS ENUM ('SUCCESS', 'FAILED', 'PARTIAL');

-- AlterTable: convert existing PaymentSyncRun rows to the new enums.
-- Unknown legacy values are mapped to safe defaults so the migration never
-- fails on dirty data:
--   • trigger: unknown → 'cron' (the scheduled default)
--   • status:  unknown → 'error' (never hide a broken run as 'success')
ALTER TABLE "PaymentSyncRun"
  ALTER COLUMN "trigger" TYPE "SyncTrigger"
    USING (
      CASE
        WHEN lower("trigger") IN ('cron', 'admin') THEN lower("trigger")::"SyncTrigger"
        ELSE 'cron'::"SyncTrigger"
      END
    ),
  ALTER COLUMN "status" TYPE "SyncRunStatus"
    USING (
      CASE
        WHEN "status" IN ('running', 'success', 'error') THEN "status"::"SyncRunStatus"
        WHEN lower("status") IN ('running', 'success', 'error') THEN lower("status")::"SyncRunStatus"
        ELSE 'error'::"SyncRunStatus"
      END
    );

-- AlterTable: convert existing CronExecutionLog rows to the new enum.
-- Matching is case-insensitive for legacy rows; unknown → 'FAILED' so they
-- surface in status dashboards instead of masquerading as success.
ALTER TABLE "CronExecutionLog"
  ALTER COLUMN "status" DROP DEFAULT,
  ALTER COLUMN "status" TYPE "CronRunStatus"
    USING (
      CASE
        WHEN upper("status") = 'SUCCESS' THEN 'SUCCESS'::"CronRunStatus"
        WHEN upper("status") = 'FAILED' THEN 'FAILED'::"CronRunStatus"
        WHEN upper("status") = 'PARTIAL' THEN 'PARTIAL'::"CronRunStatus"
        ELSE 'FAILED'::"CronRunStatus"
      END
    ),
  ALTER COLUMN "status" SET DEFAULT 'SUCCESS';
