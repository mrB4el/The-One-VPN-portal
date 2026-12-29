import type { Backend, PrismaClient } from "@prisma/client";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import { subscriptionAccess } from "../services/subscription-access.js";
import { storeVlessSubscription, vlessAad, type SubscriptionBinding } from "../providers/panels/3xui/subscription.js";
import { claim, lockLease, finishJob, MAX_ATTEMPTS, type Result } from "./lease.js";

import { resolvePanel, canReadPanel } from "../services/xui-policy.js";
import { XuiClient } from "../providers/panels/xui.js";
import { createPanelRegistry } from "../providers/panels/registry.js";
import { runSuspension } from "./suspension.js";

const local = z.object({
  XUI_BACKEND_ID: z.coerce.number().int().positive().max(2147483647),
  XUI_INBOUND_ID: z.coerce.number().int().positive().max(2147483647),
  XUI_PANEL_GUID: z.string().uuid(),
  XUI_TOKEN: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/),
  XUI_DERIVATION_KEY_HEX: z.string().regex(/^[0-9a-f]{64}$/),
  XUI_SUB_BASE: z.string().max(1900).refine(raw => {
    const url = URL.parse(raw);
    return url?.protocol === "https:" && !url.username && !url.password && url.href === raw &&
      !/[?#]/.test(raw) && /^\/[A-Za-z0-9_/-]*\/$/.test(url.pathname);
  }),
});

export async function runLocalXui(db: PrismaClient, config: AppConfig, env: NodeJS.ProcessEnv) {
  const parsed = local.safeParse(env);
  const encryptionKey = config.subscriptionKeyHex;
  if (!parsed.success || !encryptionKey || encryptionKey.toLowerCase() === parsed.data.XUI_DERIVATION_KEY_HEX)
    throw new Error("XUI_CONFIG");
  const opts = parsed.data;
  const backend = await db.backend.findUnique({where:{id:opts.XUI_BACKEND_ID}});
  if (!backend?.enabled || backend.kind !== "3xui" || backend.baseUrl !== "http://127.0.0.1:2053" ||
      backend.credentialsRef !== "env:XUI_TOKEN") throw new Error("XUI_CONFIG");
  const panels = createPanelRegistry([backend], new Map([["3xui", () => ({})]]));
  const suspension = await runSuspension(db, backend, panels);
  if (suspension !== "IDLE") return suspension;
  const client = new XuiClient(backend.baseUrl, opts.XUI_TOKEN);
  return runXuiRefresh(db, backend, config, (binding) => client.sealSubscription({
    panelGuid:opts.XUI_PANEL_GUID, inboundId:opts.XUI_INBOUND_ID, deviceId: binding.deviceId,
  },opts.XUI_DERIVATION_KEY_HEX,{...binding,base:opts.XUI_SUB_BASE,encryptionKey}));
}

const intent = z.object({assignmentId:z.number().int().positive(),version:z.number().int().nonnegative()}).strict();

// Read-only at the panel. This callback cannot be used to provision or resume clients.
export async function runXuiRefresh(
  db: PrismaClient, backend: Backend, config: AppConfig,
  seal: (binding: Readonly<SubscriptionBinding>) => Promise<string>,
) {
  const key = config.subscriptionKeyHex;
  if (!key || !backend.enabled || backend.kind !== "3xui") throw new Error("XUI_CONFIG");
  const job = await claim(db, backend.id, "resync");
  if (!job) return "IDLE";
  const { userId, backendId, attempts, idempotencyKey } = job;
  const parsed = intent.safeParse(job.payloadJson);
  const prefix = `resync:${userId}:${backendId}:`;
  const checkpoint = (previous?: SubscriptionBinding, value?: string) => db.$transaction(async tx => {
    if (!await lockLease(tx, job)) return {status:"LOST" as const};
    const finish = (result:Result) => finishJob(tx, job, result);
    if (!parsed.success || !idempotencyKey.startsWith(prefix) || !z.string().uuid().safeParse(idempotencyKey.slice(prefix.length)).success)
      return finish({status:"FAILED",code:"INVALID_INTENT"});
    if (attempts > MAX_ATTEMPTS) return finish({status:"FAILED",code:"LEASE_EXHAUSTED"});
    const current = await tx.backend.findUniqueOrThrow({where:{id:backendId}});
    if (!current.enabled || current.kind !== backend.kind || current.baseUrl !== backend.baseUrl || current.credentialsRef !== backend.credentialsRef)
      return finish({status:"FAILED",code:"CONFIG_CHANGED"});
    const {assignmentId,version} = parsed.data;
    const {user,eligible,granted,assignedGroup} = await subscriptionAccess(config,tx,userId);
    if(current.updatedAt.getTime()!==backend.updatedAt.getTime() || !canReadPanel(config,current,assignedGroup,!!eligible))
      return finish({status:"SUPERSEDED",code:"STALE_INTENT"});
    const row = user.backendUsers.find(a=>a.backendId===backendId && a.id===assignmentId && a.version===version && a.lastSyncedAt);
    const externalResourceId = row?.externalResourceId;
    const devices = user.devices.filter(d=>d.backendId===backendId && d.backendResourceId===externalResourceId);
    const device = devices[0];
    const resolved = resolvePanel(config,current);
    const protocol = resolved?.policy.protocol;
    if (!granted || !externalResourceId || devices.length!==1 || !device || device.protocol!==(protocol ?? "VLESS") ||
        device.desiredStatus!=="enabled" || device.confirmedStatus!=="enabled")
      return finish({status:"SUPERSEDED",code:"STALE_INTENT"});
    if (resolved && !resolved.target.subBase && (protocol ?? "VLESS") !== "CSQTT")
      return finish({status:"FAILED",code:"XUI_SUB_CONFIG"});
    if (await tx.backendUser.count({where:{backendId,externalResourceId}})!==1)
      return finish({status:"FAILED",code:"AMBIGUOUS_RESOURCE"});
    const binding = {userId,backendId,deviceId:device.id,assignmentId,version,externalResourceId};
    if (!previous) return {status:"READY" as const,binding};
    if (vlessAad(previous)!==vlessAad(binding)) return finish({status:"SUPERSEDED",code:"BINDING_CHANGED"});
    if (!value) return finish({status:"PENDING",code:"XUI_SUB_UNVERIFIED"});
    await storeVlessSubscription(tx,binding,value,key,protocol);
    await tx.backendUser.update({where:{id:assignmentId},data:{lastSyncedAt:new Date()}});
    return finish({status:"DONE"});
  });
  const start = await checkpoint();
  if (start.status!=="READY") return start.status;
  let value: string;
  try { value = await seal(Object.freeze(start.binding)); }
  catch { return (await checkpoint(start.binding)).status; }
  return (await checkpoint(start.binding,value)).status;
}