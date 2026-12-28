import { randomUUID } from "node:crypto";
import type { Backend, Prisma, SyncJob } from "@prisma/client";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import { ApiError } from "../errors.js";
import { MAX_ATTEMPTS } from "../workers/lease.js";
import { recordAudit } from "./audit.js";
import { subscriptionAccess } from "./subscription-access.js";
import type { PanelModules } from "../providers/panels/modules.js";

import { retryableRemoval, requeueRemoval } from "./retry-removal.js";

const intent = z.object({ assignmentId: z.number().int().positive(), version: z.number().int().nonnegative() }).strict();
const conflict = () => new ApiError("CONFLICT", "Job cannot be retried", 409);

function exhaustedResync(job: SyncJob) {
  const prefix = `resync:${job.userId}:${job.backendId}:`;
  return job.action === "resync" && job.status === "FAILED" && job.completedAt !== null &&
    job.attempts === MAX_ATTEMPTS &&
    job.idempotencyKey.startsWith(prefix) && z.string().uuid().safeParse(job.idempotencyKey.slice(prefix.length)).success &&
    intent.safeParse(job.payloadJson).success;
}

export function retryCandidate(modules: PanelModules, job: SyncJob & {backend: Backend}) {
  if (job.action === "suspend") return retryableRemoval(job, modules.devicePolicy(job.backend));
  return exhaustedResync(job) && !!modules.resyncRetry(job.backend, job.lastError);
}

// Keep the original terminal record and its fencing token. Serialize with admin resync
// and the worker; a successor permanently supersedes this retry decision.
export async function retryJob(tx: Prisma.TransactionClient, config: AppConfig, modules: PanelModules, id: number, actorId: number, expectedAttempts?:number) {
  const source = await tx.syncJob.findUnique({ where: { id } });
  if (!source) throw new ApiError("NOT_FOUND", "Unknown job", 404);
  if (expectedAttempts !== undefined && expectedAttempts !== source.attempts) throw conflict();
  if (source.action === "suspend") {
    const queued = await requeueRemoval(tx,source,panel=>modules.devicePolicy(panel),actorId);
    if (!queued) throw conflict();
    return queued;
  }
  if (!exhaustedResync(source)) throw conflict();
  const { userId, backendId } = source;
  await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "BackendUser" WHERE "userId"=${userId} AND "backendId"=${backendId} FOR UPDATE`;
  const [panel] = await tx.$queryRaw<Backend[]>`SELECT * FROM "Backend" WHERE id=${backendId} FOR SHARE`;
  const policy = panel && modules.resyncRetry(panel, source.lastError);
  if (!policy || await tx.syncJob.findFirst({ where: {
    userId, backendId, action: "resync", OR: [{ id: { gt: id } }, { status: { in: ["RUNNING", "PENDING"] } }],
  } })) throw conflict();
  const { user, granted, assignedGroup } = await subscriptionAccess(config, tx, userId);
  const payloadJson = intent.parse(source.payloadJson);
  const assignment = user.backendUsers.find(row => row.backendId === backendId &&
    row.id === payloadJson.assignmentId && row.version === payloadJson.version);
  const resource = assignment?.externalResourceId;
  const devices = user.devices.filter(d => d.backendId === backendId && d.backendResourceId === resource);
  const device = devices[0];
  if (!granted || user.role !== "USER" || !policy.allows(assignedGroup, granted) ||
      !assignment?.lastSyncedAt || !resource || devices.length !== 1 || !device || device.protocol !== policy.protocol ||
      device.confirmedStatus !== "enabled" || device.desiredStatus !== "enabled" ||
      await tx.backendUser.count({ where: { backendId, externalResourceId: resource } }) !== 1) throw conflict();
  const job = await tx.syncJob.create({ data: {
    userId, backendId, action: "resync", payloadJson,
    idempotencyKey: `resync:${userId}:${backendId}:${randomUUID()}`,
  } });
  await recordAudit(tx, {
    actorType: "admin", actorId: String(actorId), action: "admin.job.retry", success: true,
    targetType: "job", targetId: String(id), backendId, metadata: { jobId: job.id, userId, attempts:source.attempts, code:source.lastError },
  });
  return { sourceId: id, jobId: job.id };
}
