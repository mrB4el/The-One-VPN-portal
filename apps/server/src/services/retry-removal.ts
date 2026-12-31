import { createHash } from "node:crypto";
import type { Backend, BackendUser, Prisma, SyncJob, VpnDevice } from "@prisma/client";
import { z } from "zod";
import { suspensionKey } from "../providers/panels/suspension.js";
import { MAX_ATTEMPTS } from "../workers/lease.js";
import { recordAudit } from "./audit.js";

export const removalIntent = z.object({
  assignmentId: z.number().int().positive(), version: z.number().int().nonnegative(),
  deviceId: z.number().int().positive(), binding: z.string().optional(),
  operation: z.enum(["rotate", "remove"]).optional(), revision: z.string().uuid().optional(),
  retryAttempt: z.number().int().positive().optional(),
}).strict();
export function removalBinding(userId:number, panel:Backend, deviceId:number, externalId:string) {
  return createHash("sha256").update(JSON.stringify([userId,panel.id,panel.kind,panel.baseUrl,
    panel.credentialsRef,deviceId,externalId])).digest("hex");
}

// Shared by the worker selection and the admin queue. This is a probe window,
// never authorization to replay a write or evidence of remote revocation.
export const recoveryLimit = MAX_ATTEMPTS + 2;
export function recoveryCheckAt(job: SyncJob, policy?: Policy) {
  if (!retryableRemoval(job, policy)) return null;
  if (job.lastError === "PANEL_OFFLINE" || (job.attempts < recoveryLimit &&
      (job.lastError === "REVOKE_PENDING" || job.lastError === "BACKEND_UNSUPPORTED"))) return job.availableAt;
  return null;
}

type Policy = {revision:string; protocol:string};
export function retryableRemoval(job:SyncJob, policy?:Policy) {
  if (!policy || job.action !== "suspend" || !job.completedAt) return false;
  // A panel upgraded ahead of the portal refuses the call; it works again after the portal update.
  const unsupported = job.status === "UNSUPPORTED" && job.lastError === "BACKEND_UNSUPPORTED";
  if (!unsupported && job.status !== "FAILED") return false;
  const authDenied = job.lastError === "PANEL_AUTH_REQUIRED" && job.attempts > 0;
  if (!unsupported && !authDenied && (job.attempts < MAX_ATTEMPTS ||
      !["PANEL_OFFLINE", "REVOKE_PENDING", "LEASE_EXHAUSTED"].includes(job.lastError ?? ""))) return false;
  const p = removalIntent.safeParse(job.payloadJson).data;
  return !!p?.binding && (!p.operation || p.revision === policy.revision) &&
    job.idempotencyKey === suspensionKey(p.assignmentId,p.version,p.deviceId);
}

type Assignment = Pick<BackendUser,"id"|"userId"|"backendId"|"version"|"desiredStatus">;
type Device = Pick<VpnDevice,"userId"|"backendId"|"protocol"|"desiredStatus"|"backendResourceId">;

function currentTarget(job: SyncJob, panel: Backend, policy: Policy, p: z.infer<typeof removalIntent>,
    assignment: Assignment | null | undefined, device: Device | null | undefined) {
  return assignment?.id === p.assignmentId && assignment.version === p.version &&
    assignment.userId === job.userId && assignment.backendId === job.backendId &&
    assignment.desiredStatus === (p.operation ? "enabled" : "disabled") &&
    !!device?.backendResourceId && device.userId === job.userId && device.backendId === job.backendId &&
    device.protocol === policy.protocol && (!p.operation || device.desiredStatus === p.operation) &&
    removalBinding(job.userId,panel,p.deviceId,device.backendResourceId) === p.binding;
}

// Two bounded reads for the entire page. Only the locked recheck authorizes a retry.
export async function currentRemovals(db: Prisma.TransactionClient, jobs: (SyncJob & {backend:Backend})[],
    resolve: (panel:Backend)=>Policy|undefined) {
  const candidates = jobs.flatMap(job => {
    if (job.action !== "suspend" || !job.completedAt || !job.backend.enabled) return [];
    const policy = resolve(job.backend);
    if (!policy || !retryableRemoval(job,policy)) return [];
    const p = removalIntent.parse(job.payloadJson);
    if (p.assignmentId > 2147483647 || p.deviceId > 2147483647) return [];
    return [{job,policy,p}];
  });
  const checks = new Map<number,Date|null>();
  if (!candidates.length) return checks;
  const [assignments,devices] = await Promise.all([
    db.backendUser.findMany({where:{id:{in:candidates.map(c=>c.p.assignmentId)}},
      select:{id:true,userId:true,backendId:true,version:true,desiredStatus:true}}),
    db.vpnDevice.findMany({where:{id:{in:candidates.map(c=>c.p.deviceId)}},
      select:{id:true,userId:true,backendId:true,protocol:true,desiredStatus:true,backendResourceId:true}}),
  ]);
  const byAssignment = new Map(assignments.map(a=>[a.id,a]));
  const byDevice = new Map(devices.map(d=>[d.id,d]));
  for (const {job,policy,p} of candidates) {
    if (currentTarget(job,job.backend,policy,p,byAssignment.get(p.assignmentId),byDevice.get(p.deviceId)))
      checks.set(job.id,recoveryCheckAt(job,policy));
  }
  return checks;
}

// Keep the unique intent and the monotonically increasing lease fence. Authorize
// exactly one further claim. A stale browser or a second poller cannot reset it.
export async function requeueRemoval(tx:Prisma.TransactionClient, source:SyncJob,
    resolve:(panel:Backend)=>Policy|undefined, actorId?:number) {
  const {id,userId,backendId,attempts} = source;
  await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "BackendUser" WHERE "userId"=${userId} AND "backendId"=${backendId} FOR UPDATE`;
  const [panel] = await tx.$queryRaw<Backend[]>`SELECT * FROM "Backend" WHERE id=${backendId} FOR SHARE`;
  const policy = panel?.enabled ? resolve(panel) : undefined;
  const job = await tx.syncJob.findUnique({where:{id}});
  if (!panel || !policy || !job || job.attempts !== attempts || job.userId !== userId || job.backendId !== backendId ||
      !retryableRemoval(job,policy)) return;
  if (!actorId && job.lastError === "PANEL_AUTH_REQUIRED") return;
  const p = removalIntent.parse(job.payloadJson);
  const assignment = await tx.backendUser.findUnique({where:{userId_backendId:{userId,backendId}}});
  const device = await tx.vpnDevice.findUnique({where:{id:p.deviceId}});
  if (!currentTarget(job,panel,policy,p,assignment,device)) return;
  const changed = await tx.syncJob.updateMany({where:{id,status:job.status,attempts},data:{
    status:"PENDING",availableAt:new Date(),startedAt:null,completedAt:null,lastError:null,
    payloadJson:{...p,retryAttempt:attempts+1},
  }});
  if (!changed.count) return;
  await recordAudit(tx,{actorType:actorId ? "admin":"system",actorId:actorId ? String(actorId):undefined,
    action:actorId ? "admin.job.retry":"worker.recovery",targetType:"job",targetId:String(id),backendId,
    success:true,metadata:{jobId:id,attempts,code:job.lastError}});
  return {sourceId:id,jobId:id};
}
