ALTER TYPE "JobStatus" ADD VALUE 'SUPERSEDED';

CREATE TABLE "ResyncReceipt" (
  "userId" INTEGER NOT NULL,
  "requestId" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ResyncReceipt_pkey" PRIMARY KEY ("userId", "requestId")
);

CREATE INDEX "SyncJob_userId_backendId_status_idx" ON "SyncJob"("userId", "backendId", "status");
