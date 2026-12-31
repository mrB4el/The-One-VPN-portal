import { suspensionKey } from "../providers/panels/suspension.js";
import { z } from "zod";
import type { Backend } from "@prisma/client";
import { XuiClient } from "../providers/panels/xui.js";
import type { AppConfig } from "../config.js";

import { protocols } from "../providers/panels/lucx/adapter.js";
import { policyAllows, policyGroups } from "./xui-groups.js";
export { allPanelGroup, policyAllows, policyGroups } from "./xui-groups.js";
const profile = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
    guid: z.string().uuid(),
    base: z.string().max(512),
    subBase: z.string().max(1800).optional(),
    managedToken: z.boolean().optional(),
  })
  .strict();
export type Profile = z.infer<typeof profile> & { token: string; key: string; portal?: boolean; autoMember?:boolean; vlessBase?: string; memberBase?: string; memberKey?: string; memberCheckBase?: string; memberCheckKey?: string };
// A portal profile keeps its secret URL in the encrypted store, not Backend.
export function profileBinding(p: Profile) {
  return p.portal ? `portal:${p.id}:${p.guid}` : p.base;
}
export function loadProfiles(
  env: NodeJS.ProcessEnv,
  encryptionKey?: string,
): Profile[] {
  try {
    const rows = z
      .array(profile)
      .max(64)
      .parse(JSON.parse(env.XUI_PROFILES ?? "[]"));
    const unique = new Set<string>();
    return rows.map((p) => {
      const token = env[`XUI_${p.id.toUpperCase()}_TOKEN`] ?? "";
      const key = env[`XUI_${p.id.toUpperCase()}_KEY`] ?? "";
      // Portal-managed profiles may omit subBase for verified CSQTT-only LucX targets.
      // Legacy/static profiles and all stored profiles with a base remain validated unchanged.
      if (!p.managedToken && p.subBase === undefined) throw Error();
      const sub = p.subBase === undefined ? undefined : new URL(p.subBase);
      if (
        !encryptionKey ||
        !/^[a-f0-9]{64}$/.test(key) ||
        key === encryptionKey.toLowerCase() ||
        (sub && (
          sub.protocol !== "https:" ||
          sub.username ||
          sub.password ||
          sub.href !== p.subBase ||
          /[?#]/.test(p.subBase!) ||
          !/^\/[A-Za-z0-9_/-]*\/$/.test(sub.pathname)
        ))
      )
        throw Error();
      if (p.managedToken && (token || !p.base.startsWith("https://"))) throw Error();
      XuiClient.validateBase(p.base);
      if (!p.managedToken) new XuiClient(p.base, token);
      for (const id of [
        p.id,
        p.guid.toLowerCase(),
        new URL(p.base).href.replace(/\/+$/, ""),
      ]) {
        if (unique.has(id)) throw Error();
        unique.add(id);
      }
      return { ...p, token, key };
    });
  } catch {
    throw new Error("Invalid XUI_PROFILES or credentials");
  }
}
export const settings = z.object({
  profile: profile.shape.id,
  protocol: protocols.optional(),
  native: z.literal(true).optional(),
  inboundId: z.number().int().positive(),
  provider: z.string().min(1),
  group: z.string().min(1).max(256),
  accessGroups: z.array(z.object({
    provider: z.string().min(1),
    group: z.string().min(1).max(256),
  }).strict()).min(1).max(64).optional(),
  limit: z.number().int().min(1).max(20),
});
export const managed = settings
  // Renames invalidate open editors, not in-flight worker intents pinned to revision.
  .extend({ guid: z.string().uuid(), revision: z.string().uuid(), editorRevision: z.string().uuid().optional(),
    backfill:z.object({through:z.number().int().positive(),after:z.number().int().nonnegative()}).strict().optional() })
  .strict();
export function resolvePanel(config: AppConfig, b: Backend) {
  const result = managed.safeParse(b.capabilitiesJson);
  if (!result.success || b.kind !== "3xui") return;
  const policy = result.data;
  const target = config.xuiProfiles?.find(
    (p) =>
      p.id === policy.profile &&
      p.guid === policy.guid &&
      profileBinding(p) === b.baseUrl &&
      b.credentialsRef === `xui:${p.id}`,
  );
  if (target) return { policy, target };
}

import type { Prisma, PrismaClient } from "@prisma/client";
import { reserveDevice } from "./reserve-device.js";
import { subscriptionAccess } from "./subscription-access.js";
import { recordAudit } from "./audit.js";

// A profile disappearing, or a more specific group disappearing, must deny cached links too.
export function canReadPanel(
  config: AppConfig,
  b: Backend,
  allowed: (provider: string, group: string) => boolean,
  allUsers = false,
) {
  if (!b.credentialsRef.startsWith("xui:")) return true;
  const entry = resolvePanel(config, b);
  return !!entry && policyAllows(entry.policy, allowed, allUsers);
}

// Called only inside the primary login transaction with the owner locked.
export async function planXui(
  tx: Prisma.TransactionClient,
  config: AppConfig,
  userId: number,
) {
  if (!config.xuiProfiles?.length) return;
  const { user, eligible, assignedGroup } = await subscriptionAccess(config, tx, userId);
  if (user.role !== "USER") return;
  const panels = await tx.$queryRaw<
    Backend[]
  >`SELECT * FROM "Backend" WHERE kind='3xui' AND enabled AND "credentialsRef" LIKE 'xui:%' ORDER BY id FOR SHARE`;
  for (const backend of panels) {
    const entry = resolvePanel(config, backend);
    if (!entry) continue;
    const { revision } = entry.policy;
    const backendId = backend.id;
    const existing = await tx.backendUser.findUnique({
      where: { userId_backendId: { userId, backendId } },
    });
    if (!policyAllows(entry.policy, assignedGroup, !!eligible)) {
      if (existing?.desiredStatus === "enabled") {
        const row = await tx.backendUser.update({
          where: { id: existing.id },
          data: { desiredStatus: "disabled", version: { increment: 1 } },
        });
        const issued = await tx.vpnDevice.findMany({
          where: { userId, backendId, backendResourceId: { not: null } },
          orderBy: { id: "asc" },
        });
        for (const device of issued) {
          await tx.syncJob.create({
            data: {
              userId, backendId, action: "suspend",
              idempotencyKey: suspensionKey(row.id, row.version, device.id),
              payloadJson: { assignmentId: row.id, version: row.version, deviceId: device.id },
            },
          });
        }
      }
      continue;
    }
    if (existing) continue; // Neither resume nor replace a previously disabled assignment.
    await enqueueAssignment(tx, userId, backendId, revision);
  }
}

async function enqueueAssignment(
  tx: Prisma.TransactionClient, userId: number, backendId: number,
  revision: string, adminId?: number,
) {
  const row = await tx.backendUser.create({
    data: { userId, backendId, desiredStatus: "enabled" },
  });
  // No provision here: the client is issued per device when the user reserves
  // one (ADR-0008), carrying the panel revision at that point.
  void revision;
  await recordAudit(tx, {
    actorType: adminId === undefined ? "system" : "admin",
    actorId: adminId === undefined ? undefined : String(adminId),
    action: "xui.assignment.requested",
    targetType: "user",
    targetId: String(userId),
    backendId,
    success: true,
  });
  return row;
}

// Bounded transaction, no vendor I/O. Cursor and jobs commit together. Always
// lock users before the panel, in the same order as login and reservations.
export async function backfillPanel(db:PrismaClient,config:AppConfig,backend:Backend) {
  const snapshot=resolvePanel(config,backend)?.policy;
  const batch=snapshot?.backfill;
  if(!snapshot || !batch) return;
  const backendId=backend.id;
  await db.$transaction(async tx=>{
    const users=await tx.$queryRaw<{id:number}[]>`SELECT id FROM "User"
      WHERE id > ${batch.after} AND id <= ${batch.through} AND role='USER'
      AND "enabledByPolicy" AND NOT "adminBlocked" AND status IN ('ACTIVE','PROVISIONING')
      ORDER BY id LIMIT 16 FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "Backend" WHERE id=${backendId} FOR UPDATE`;
    const current=await tx.backend.findUnique({where:{id:backendId}});
    if(!current?.enabled) return;
    const policy=resolvePanel(config,current)?.policy;
    if(!policy || policy.revision!==snapshot.revision || policy.backfill?.after!==batch.after) return;
    for(const {id:userId} of users){
      const {user,eligible,assignedGroup}=await subscriptionAccess(config,tx,userId);
      if(!eligible || user.role!=="USER" || !policyAllows(policy,assignedGroup,true) ||
         user.devices.some(d=>d.backendId===backendId)) continue;
      const existing=await tx.backendUser.findUnique({where:{userId_backendId:{userId,backendId}}});
      if(existing && (existing.desiredStatus!=="enabled" || existing.confirmedStatus!==null || existing.lastError ||
        await tx.syncJob.count({where:{userId,backendId,action:"provision"}}))) continue;
      const assignment=existing ?? await enqueueAssignment(tx,userId,backendId,policy.revision);
      const id=await reserveDevice(tx,userId,`VPN #${backendId}`,{
        backendId,assignmentId:assignment.id,version:assignment.version,revision:policy.revision,
        policy:{protocol:policy.protocol ?? "VLESS",slotPrefix:"xui-slot:"},
      });
      await recordAudit(tx,{actorType:"system",action:"device.reserve",backendId,targetType:"device",targetId:String(id),success:true});
    }
    const {backfill,...rest}=policy;
    const after=users.at(-1)?.id ?? batch.through;
    const next=users.length===16 && after<batch.through ? {...rest,backfill:{...batch,after}} : rest;
    await tx.backend.update({where:{id:backendId},data:{capabilitiesJson:next}});
  });
}

export async function assignmentOptions(
  tx: Prisma.TransactionClient, config: AppConfig, userId: number, backendId?: number,
) {
  const { user, eligible, assignedGroup } = await subscriptionAccess(config, tx, userId);
  if (user.role !== "USER") return [];
  const panels = await tx.backend.findMany({
    where: {
      id: backendId, kind: "3xui", enabled: true,
      backendUsers: { none: { userId, desiredStatus: {not:"disabled"} } },
    },
    include: {
      backendUsers: {where:{userId},select:{id:true,version:true,externalResourceId:true}},
      devices: {where:{userId},select:{id:true,backendResourceId:true,confirmedStatus:true,desiredStatus:true}},
      jobs: {where:{userId,status:{in:["RUNNING","PENDING"]}},select:{id:true},take:1},
    },
    orderBy: { id: "asc" },
  });
  const keys = panels.flatMap(panel => {
    const row = panel.backendUsers[0];
    return row ? panel.devices.map(d => suspensionKey(row.id,row.version,d.id)) : [];
  });
  const completed = keys.length ? await tx.syncJob.findMany({where:{userId,action:"suspend",status:"DONE",
    completedAt:{not:null},idempotencyKey:{in:keys}},select:{backendId:true,idempotencyKey:true}}) : [];
  const verified = new Set(completed.map(j=>`${j.backendId}:${j.idempotencyKey}`));
  return panels.flatMap(panel => {
    const row = panel.backendUsers[0];
    if (row && (!row.version || row.externalResourceId !== null || panel.jobs.length ||
      panel.devices.some(d=>d.backendResourceId ? d.confirmedStatus !== "disabled" ||
        !verified.has(`${panel.id}:${suspensionKey(row.id,row.version,d.id)}`) :
        d.desiredStatus !== "requested" || d.confirmedStatus !== null))) return [];
    if (!row && panel.devices.length) return [];
    const policy = resolvePanel(config, panel)?.policy;
    if (!policy || !policyAllows(policy, assignedGroup, !!eligible)) return [];
    return [{ backendId: panel.id, name: panel.name, group: policyGroups(policy).map(group => group.group).join(", "),
      revision: policy.revision, ...(row && {restoreVersion:row.version}) }];
  });
}

export async function requestAssignment(
  tx: Prisma.TransactionClient, config: AppConfig, userId: number, adminId: number,
  { backendId, revision, restoreVersion }: { backendId: number; revision: string; restoreVersion?: number },
) {
  // Match login lock order. Ordinary assignment requests cannot undo suspension.
  const users = await tx.$queryRaw<{ id: number }[]>`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
  if (!users.length) return false;
  await tx.$queryRaw`SELECT id FROM "Backend" WHERE id = ${backendId} FOR SHARE`;
  const [option] = await assignmentOptions(tx, config, userId, backendId);
  if (!option || option.revision !== revision || option.restoreVersion !== restoreVersion) return false;
  if (restoreVersion !== undefined) {
    const where = {userId,backendId};
    const changed = await tx.backendUser.updateMany({where:{...where,version:restoreVersion,desiredStatus:"disabled"},
      data:{version:{increment:1},desiredStatus:"enabled",confirmedStatus:null,lastSyncedAt:null,lastError:null}});
    if (!changed.count) return false;
    // The owner lock protects the verified set above. Never reuse old device IDs or ciphertext.
    const retired = await tx.vpnDevice.deleteMany({where});
    await recordAudit(tx,{actorType:"admin",actorId:String(adminId),action:"xui.assignment.restored",
      backendId,targetType:"user",targetId:String(userId),success:true,
      metadata:{backendId,previousVersion:restoreVersion,retiredDevices:retired.count}});
    return true;
  }
  await enqueueAssignment(tx, userId, backendId, revision, adminId);
  return true;
}