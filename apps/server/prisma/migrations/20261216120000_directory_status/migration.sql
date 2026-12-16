BEGIN;
CREATE TYPE "DirectoryStatus" AS ENUM ('UNMANAGED', 'UNKNOWN', 'ACTIVE', 'DISABLED', 'DELETED');
ALTER TABLE "ExternalIdentity"
  ADD COLUMN "directoryStatus" "DirectoryStatus" NOT NULL DEFAULT 'UNMANAGED',
  ADD COLUMN "lastAttemptAt" TIMESTAMP(3),
  ADD COLUMN "checkedAt" TIMESTAMP(3),
  ADD COLUMN "validUntil" TIMESTAMP(3);
CREATE INDEX "ExternalIdentity_validUntil_idx" ON "ExternalIdentity"("validUntil");
COMMIT;
