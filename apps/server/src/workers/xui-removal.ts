import { randomUUID } from "node:crypto";
import type { Backend, PrismaClient, Prisma, SyncJob } from "@prisma/client";
import { recordAudit } from "../services/audit.js";
import { removalIntent as payloadSchema, removalBinding, requeueRemoval, recoveryLimit, currentRemovals } from "../services/retry-removal.js";
import type { AppConfig } from "../config.js";
import { ApiError } from "../errors.js";
import { XuiClient } from "../providers/panels/xui.js";
import { resolvePanel } from "../services/xui-policy.js";
import { suspensionKey } from "../providers/panels/suspension.js";
import { claim, lockLease, finishJob, MAX_ATTEMPTS, RECOVERY_DELAY_MS, type Result } from "./lease.js";

import { mode } from "../providers/panels/lucx/adapter.js";


const retry = (code: string): Result => ({ status: "PENDING", code });

// Bound even non-cooperative transports. A timeout cannot recall a transmitted
// delete, so the readback in deleteClient — not this race — decides success.
async function bounded<T>(call: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("timeout"));
      }, 10000);
    });
    return await Promise.race([call(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

// Removing an owner's slot and certifying key revocation are independent facts.
// Keep the remote identity for future suspension; never issue a replacement here.
async function retireSlot(tx: Prisma.TransactionClient, job: SyncJob, deviceId: number) {
  const {userId,backendId} = job;
  const changed = await tx.vpnDevice.updateMany({
    where:{id:deviceId,userId,backendId,protocol:"CSQTT",desiredStatus:"remove",subscriptionCiphertext:null},
    data:{desiredStatus:"removed_unverified",confirmedStatus:"panel_absent"},
  });
  if (changed.count) await recordAudit(tx,{
    actorType:"system",action:"device.slot_released",success:true,backendId,
    targetType:"device",targetId:String(deviceId),
    metadata:{jobId:job.id,revocationConfirmed:false,code:"PANEL_REMOVED_UNVERIFIED"},
  });
}

// One read-only panel check per old request per cooldown. A historical error
// (including ambiguous pre-1.12 errors) never suffices to release capacity.
async function reconcileSlot(db: PrismaClient, backend: Backend, config: AppConfig, send: typeof fetch) {
  const entry = resolvePanel(config,backend);
  if (!backend.enabled || !entry || entry.policy.protocol !== "CSQTT" || !mode(entry.policy,entry.target).native) return;
  const backendId=backend.id;
  const [job] = await db.$queryRaw<SyncJob[]>`
    SELECT j.* FROM "SyncJob" j JOIN "VpnDevice" d ON d."backendId"=j."backendId" AND d."userId"=j."userId"
      AND d.id::text = j."payloadJson"->>'deviceId'
    WHERE j."backendId"=${backendId} AND j.action='suspend' AND j.status='FAILED'
      AND j."lastError" IN ('PANEL_REMOVED_UNVERIFIED','BACKEND_UNAVAILABLE')
      AND j."payloadJson"->>'operation'='remove' AND d."desiredStatus"='remove' AND d.protocol='CSQTT'
      AND j."availableAt"<=clock_timestamp() ORDER BY j."availableAt",j.id LIMIT 1`;
  if (!job) return;
  const p=payloadSchema.safeParse(job.payloadJson).data;
  const {id,userId}=job;
  const reserved=await db.syncJob.updateMany({where:{id,status:"FAILED",availableAt:job.availableAt},
    data:{availableAt:new Date(Date.now() + RECOVERY_DELAY_MS)}});
  if (!reserved.count || !p?.binding || p.operation!=="remove" || p.revision!==entry.policy.revision ||
      job.idempotencyKey!==suspensionKey(p.assignmentId,p.version,p.deviceId)) return;
  const {deviceId}=p;
  const device=await db.vpnDevice.findUnique({where:{id:deviceId}});
  const externalId=device?.backendResourceId;
  if (!externalId || removalBinding(userId,backend,deviceId,externalId)!==p.binding) return;
  const {target,policy}=entry;
  const client=new XuiClient(target.base,target.token,send,mode(policy,target));
  const absent=await bounded(signal=>client.nativeClientAbsent({deviceId,panelGuid:policy.guid,
    inboundId:policy.inboundId},target.key,externalId,signal)).catch(()=>false);
  if (!absent) return;
  await db.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "BackendUser" WHERE id=${p.assignmentId} FOR UPDATE`;
    const [panel]=await tx.$queryRaw<Backend[]>`SELECT * FROM "Backend" WHERE id=${backendId} FOR SHARE`;
    const current=panel?.enabled && resolvePanel(config,panel);
    if (!current || current.policy.revision!==p.revision || current.policy.guid!==policy.guid ||
        current.policy.inboundId!==policy.inboundId || current.policy.protocol!=="CSQTT" ||
        !mode(current.policy,current.target).native ||
        !await tx.backendUser.count({where:{id:p.assignmentId,userId,backendId,version:p.version,desiredStatus:"enabled"}}) ||
        !await tx.syncJob.count({where:{id,status:"FAILED",attempts:job.attempts,lastError:job.lastError}}) ||
        !await tx.vpnDevice.count({where:{id:deviceId,userId,backendId,backendResourceId:externalId}})) return;
    await retireSlot(tx,job,deviceId);
  });
}

// Revoke one device's client on a managed 3X-UI panel by deletion (ADR-0008).
// Absence on readback is the only success proof; reconnect is then denied and
// the old subscription dies. Never re-enable or replace here.
export async function runXuiRemoval(
  db: PrismaClient,
  backend: Backend,
  config: AppConfig,
  fetchImpl: typeof fetch = fetch,
) {
  const entry = resolvePanel(config, backend);
  let claimed = await claim(db, backend.id, "suspend", "device");
  if (!claimed && entry && backend.enabled) {
    // Reserve a probe window without holding DB locks over network I/O. Include
    // legacy network failures. Limit ambiguous readbacks to two extra attempts
    // rather than issuing deletion requests indefinitely against a healthy panel.
    const due = await db.syncJob.findFirst({where:{backendId:backend.id,action:"suspend",
      availableAt:{lte:new Date()},payloadJson:{path:["deviceId"],gt:0},
      OR:[{status:"FAILED",lastError:"PANEL_OFFLINE"},
        {status:"FAILED",lastError:"REVOKE_PENDING",attempts:{gte:MAX_ATTEMPTS,lt:recoveryLimit}},
        {status:"UNSUPPORTED",lastError:"BACKEND_UNSUPPORTED",attempts:{lt:recoveryLimit}}]},
      orderBy:[{availableAt:"asc"},{id:"asc"}]});
    if (due) {
      const reserved = await db.syncJob.updateMany({where:{id:due.id,status:due.status,attempts:due.attempts,
        availableAt:due.availableAt},data:{availableAt:new Date(Date.now() + RECOVERY_DELAY_MS)}});
      // Skip obsolete targets before panel I/O. Requeue still checks under locks.
      const current = reserved.count && await currentRemovals(db, [{...due,backend}], () => ({
        revision: entry.policy.revision, protocol: entry.policy.protocol ?? "VLESS",
      }));
      if (current && current.get(due.id)) {
        const probe = new XuiClient(entry.target.base,entry.target.token,fetchImpl,mode(entry.policy,entry.target));
        if (await bounded(signal=>probe.discoverGuid(signal)).catch(()=>null) === entry.policy.guid) {
          const queued = await db.$transaction(tx=>requeueRemoval(tx,due,panel=>{
            const current=resolvePanel(config,panel)?.policy;
            if (current?.guid === entry.policy.guid) return {revision:current.revision,protocol:current.protocol ?? "VLESS"};
          }));
          if (queued) claimed = await claim(db,backend.id,"suspend","device");
        }
      }
    }
  }
  if (!claimed) {
    await reconcileSlot(db,backend,config,fetchImpl);
    return "IDLE";
  }
  const job = claimed;
  const { userId, backendId, id, attempts, idempotencyKey } = job;
  const parsed = payloadSchema.safeParse(job.payloadJson);
  const payload = parsed.success ? parsed.data : null;

  // Check, dispatch and finish use separate transactions. No lock spans panel I/O.
  async function checkpoint(result?: Result) {
    return db.$transaction(async (tx) => {
      if (!(await lockLease(tx, job))) return { status: "LOST" as const };
      const assignment = await tx.backendUser.findUnique({
        where: { userId_backendId: { userId, backendId } },
        include: { backend: true },
      });
      const finish = (r: Result) => finishJob(tx, job, r);
      if (
        !payload ||
        idempotencyKey !== suspensionKey(payload.assignmentId, payload.version, payload.deviceId)
      )
        return finish({ status: "FAILED", code: "INVALID_INTENT" });
      if (
        !assignment ||
        assignment.id !== payload.assignmentId ||
        assignment.version !== payload.version ||
        assignment.desiredStatus !== (payload.operation ? "enabled" : "disabled") ||
        assignment.backendId !== backend.id
      )
        return finish({ status: "SUPERSEDED", code: "STALE_INTENT" });
      if (attempts > MAX_ATTEMPTS && attempts !== payload.retryAttempt)
        return finish({ status: "FAILED", code: "LEASE_EXHAUSTED" });
      if (!assignment.backend.enabled)
        return finish(retry("BACKEND_DISABLED"));
      if (!entry || assignment.backend.kind !== "3xui")
        return finish({ status: "FAILED", code: "CONFIG_CHANGED" });
      const device = await tx.vpnDevice.findUnique({
        where: { id: payload.deviceId },
        select: { id: true, userId: true, backendId: true, backendResourceId: true, title: true, protocol:true, desiredStatus: true },
      });
      const externalId = device?.backendResourceId;
      if (!device || device.userId !== userId || device.backendId !== backendId || !externalId?.trim()) {
        // No issued client for this device (Strict never provisioned it, or the
        // device was already removed). Idempotent success, not a failure.
        return finish({ status: "DONE" });
      }
      if (device.protocol !== (entry.policy.protocol ?? "VLESS")) return finish({status:"FAILED",code:"CONFIG_CHANGED"});
      if (payload.operation && (device.desiredStatus !== payload.operation ||
          payload.revision !== entry.policy.revision))
        return finish({ status: "FAILED", code: "CONFIG_CHANGED" });
      const binding = removalBinding(userId, assignment.backend, payload.deviceId, externalId);
      if (assignment.backend.baseUrl !== backend.baseUrl || assignment.backend.credentialsRef !== backend.credentialsRef)
        return finish({status:"FAILED",code:"CONFIG_CHANGED"});
      if (payload.binding !== undefined && payload.binding !== binding)
        return finish({ status: "FAILED", code: "BINDING_CHANGED" });
      if (payload.binding === undefined) {
        await tx.syncJob.update({
          where: { id },
          data: { payloadJson: { ...payload, binding } },
        });
        payload.binding = binding;
      }
      if (!result)
        return {
          status: "READY" as const,
          externalId,
          deviceId: payload.deviceId,
          panelGuid: entry.policy.guid,
          inboundId: entry.policy.inboundId,
          variant: mode(entry.policy,entry.target),
          base: entry.target.base,
          token: entry.target.token,
          key: entry.target.key,
        };
      if (result.code === "PANEL_REMOVED_UNVERIFIED" && payload.operation === "remove") {
        const live = resolvePanel(config,assignment.backend);
        if (live && live.policy.revision === payload.revision && live.policy.protocol === "CSQTT" &&
            mode(live.policy,live.target).native) await retireSlot(tx,job,device.id);
      }
      if (result.status === "DONE" && payload.operation) {
        // Free capacity only on panel readback. A fresh row means a new UUID;
        // the replacement passes the normal provision policy checkpoint.
        await tx.vpnDevice.delete({ where: { id: device.id } });
        if (payload.operation === "rotate") {
          const replacement = await tx.vpnDevice.create({ data: {
            userId, backendId, title: device.title, protocol: device.protocol,
            policy: `xui-slot:${randomUUID()}`, desiredStatus: "requested",
          } });
          const { assignmentId, version } = payload;
          await tx.syncJob.create({ data: {
            userId, backendId, action: "provision",
            idempotencyKey: `provision:${assignmentId}:${version}:${replacement.id}`,
            payloadJson: { assignmentId, version, revision: entry.policy.revision, deviceId: replacement.id },
          } });
        }
        return finish(result);
      }
      if (result.status === "DONE")
        await tx.vpnDevice.update({
          where: { id: payload.deviceId },
          data: { confirmedStatus: "disabled" },
        });
      return finish(result);
    });
  }

  const start = await checkpoint();
  if (start.status !== "READY") return start.status;
  const client = new XuiClient(start.base, start.token, fetchImpl, start.variant);
  const target = {
    panelGuid: start.panelGuid,
    deviceId: start.deviceId,
    inboundId: start.inboundId,
  };
  let result: Result;
  try {
    const outcome = await bounded(() =>
      client.deleteClient(target, start.key, start.externalId),
    );
    result = outcome.removed ? { status: "DONE" } : retry("REVOKE_PENDING");
  } catch (e) {
    if (e instanceof ApiError && e.message === "PANEL_REMOVED_UNVERIFIED")
      result = {status:"FAILED",code:"PANEL_REMOVED_UNVERIFIED"};
    else if (e instanceof ApiError && e.retryable && ["XUI_NETWORK","XUI_HTTP"].includes(e.message))
      result = retry("PANEL_OFFLINE");
    else if (e instanceof ApiError && e.code === "BACKEND_UNSUPPORTED")
      result = { status: "UNSUPPORTED", code: e.code };
    else if (e instanceof ApiError && (e.message === "XUI_AUTH" || e.message === "XUI_SCOPE"))
      result = {status:"FAILED",code:"PANEL_AUTH_REQUIRED"};
    else if (e instanceof ApiError && !e.retryable)
      result = { status: "FAILED", code: e.code };
    else result = retry("REVOKE_PENDING");
  }
  return (await checkpoint(result)).status;
}