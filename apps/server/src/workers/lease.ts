import type { Prisma, PrismaClient, SyncJob } from "@prisma/client";
import { recordAudit } from "../services/audit.js";

export const MAX_ATTEMPTS = 5;
export const RECOVERY_DELAY_MS = 5 * 60_000;
type Outcome = "DONE" | "SUPERSEDED" | "FAILED" | "UNSUPPORTED" | "PENDING";
export type Result = { status: Outcome; code?: string };

// Claim in a single short statement. attempts is also a monotonically increasing fencing token.
export async function claim(db: PrismaClient, backendId: number,
  ...request: [action: "resync" | "provision"] | [action: "suspend", scope: "device" | "assignment"]
) {
  const [action, scope] = request;
  const [job] = await db.$queryRaw<SyncJob[]>`
 UPDATE "SyncJob" SET status='RUNNING', attempts=attempts+1, "startedAt"=clock_timestamp()
 WHERE id=(SELECT id FROM "SyncJob" WHERE "backendId"=${backendId} AND action=${action}
 -- Route before locking: the wrong worker must not spend an attempt or fail the job.
 AND (action <> 'suspend' OR ("payloadJson" ? 'deviceId') = ${scope === "device"})
 AND ((status='PENDING' AND "availableAt"<=clock_timestamp()) OR
 (status='RUNNING' AND "startedAt" < clock_timestamp()-interval '60 seconds'))
 -- Do not accept absence while a provision for this device can still write.
 AND (action <> 'suspend' OR NOT EXISTS (
   SELECT 1 FROM "SyncJob" AS issuing
   WHERE issuing."backendId"="SyncJob"."backendId" AND issuing."userId"="SyncJob"."userId"
     AND issuing.action='provision' AND issuing.status='RUNNING'
     AND issuing."startedAt">clock_timestamp()-interval '60 seconds'
     AND issuing."payloadJson"->>'deviceId'="SyncJob"."payloadJson"->>'deviceId'))
 ORDER BY "availableAt",id FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`;
  return job;
}

export async function lockLease(tx: Prisma.TransactionClient, job: SyncJob) {
  const { userId, backendId, id, attempts } = job;
  await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "BackendUser" WHERE "userId"=${userId} AND "backendId"=${backendId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "Backend" WHERE id=${backendId} FOR SHARE`;
  const owned = await tx.$queryRaw<
    { id: number }[]
  >`SELECT id FROM "SyncJob" WHERE id=${id} AND status='RUNNING' AND attempts=${attempts} AND "startedAt">clock_timestamp()-interval '60 seconds' FOR UPDATE`;
  return owned.length > 0;
}

export async function finishJob(tx: Prisma.TransactionClient, job: SyncJob, { status, code }: Result) {
  const { id, attempts, backendId } = job;
  if (status === "PENDING" && attempts >= MAX_ATTEMPTS) status = "FAILED";
  const now = new Date();
  await tx.syncJob.update({
    where: { id },
    data: {
      status,
      lastError: code ?? null,
      completedAt: status === "PENDING" ? null : now,
      availableAt:
        status === "PENDING"
          ? new Date(now.getTime() + 5000 * 2 ** (attempts - 1))
          : job.action === "suspend" && (
              (status === "FAILED" && (code === "PANEL_OFFLINE" || code === "REVOKE_PENDING")) ||
              (status === "UNSUPPORTED" && code === "BACKEND_UNSUPPORTED")
            ) ? new Date(now.getTime() + RECOVERY_DELAY_MS) : undefined,
    },
  });
  await recordAudit(tx, {
    actorType: "system",
    action: `worker.${job.action}`,
    targetType: "job",
    targetId: String(id),
    backendId,
    success: status === "DONE",
    metadata: { attempts, status, code: code ?? null },
  });
  return { status };
}
