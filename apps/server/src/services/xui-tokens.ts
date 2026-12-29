import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { AppConfig } from "../config.js";
import { ApiError } from "../errors.js";
import { decodeProfile, encodeProfile, overlaps } from "../providers/panels/3xui/profiles.js";
import type { Profile } from "./xui-policy.js";
import { recordAudit } from "./audit.js";

function binding(config: AppConfig, target: Profile, revision: string) {
  if (!config.subscriptionKeyHex) throw Error("Missing token encryption key");
  const key = Buffer.from(hkdfSync("sha256", Buffer.from(config.subscriptionKeyHex, "hex"),
    Buffer.from(target.key, "hex"), "portal/xui-token/v1", 32));
  const aad = Buffer.from(JSON.stringify([target.id, target.guid, target.base, target.subBase, revision]));
  return { key, aad };
}

// Runtime has no DELETE grant. Erase both ciphertexts and retain only reusable ID slots.
const retired = "!removed";
function configured(config: AppConfig, id: string) {
  return config.xuiTargets?.some(p => p.id === id) || config.xuiProfiles?.some(p => !p.managedToken && p.id === id);
}

export async function removeProfile(db: PrismaClient, config: AppConfig, id: string, revision: string, actor: number) {
  const conflict = () => new ApiError("CONFLICT", "Profile changed or in use", 409);
  if (!config.xuiPortal || configured(config, id)) throw conflict();
  await db.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`xui-token:${id}`}))`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('xui-profile-create'))`;
    const ref = `xui:${id}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ref}))`;
    const where = { id: { in: ["@" + id, id] } };
    const rows = await tx.xuiToken.findMany({where});
    const profile = rows.find(row => row.id === "@" + id);
    const token = rows.find(row => row.id === id);
    if (!profile || profile.secret === retired || (token ?? profile).revision !== revision ||
        await tx.backend.count({where:{credentialsRef:ref}})) throw conflict();
    await tx.xuiToken.updateMany({where, data:{secret:retired, revision:randomUUID()}});
    await recordAudit(tx, {actorType:"admin", actorId:String(actor), action:"xui.profile.remove",
      targetType:"profile", targetId:id, success:true, metadata:{revision}});
  });
  await refreshTokens(db, config).catch(() => null);
  return {removed:true};
}

// Serialize reads per process so a delayed refresh never reinstalls an older token.
const pending = new WeakMap<AppConfig, Promise<void>>();
export async function refreshTokens(db: PrismaClient, config: AppConfig) {
  if (!config.xuiPortal && !config.xuiTargets?.length) return [];
  const read = async () => {
    const targets = [...(config.xuiTargets ?? [])];
    const rows = await db.xuiToken.findMany({
      where: { secret:{not:retired}, ...(config.xuiPortal ? {} : { id: { in: targets.map(p => p.id) } }) }, orderBy: { id: "asc" },
    });
    const profiles = config.xuiProfiles ??= [];
    const next = profiles.filter(p => !p.managedToken);
    const unavailable: { id: string; revision: string; unavailable: true }[] = [];
    for (const row of rows.filter(r => r.id.startsWith("@"))) {
      try {
        const target = decodeProfile(config.subscriptionKeyHex!, row);
        if ([...next,...targets].some(p => overlaps(p,target))) throw Error("Profile conflict");
        targets.push(target);
      } catch {
        unavailable.push({id:row.id.slice(1),revision:row.revision,unavailable:true});
      }
    }
    const catalog = targets.map(target => {
      const row = rows.find(r => r.id === target.id);
      if (!row) return { id: target.id, revision: null, ...(target.portal ? {unavailable:true} : {}) };
      let token: string;
      try {
        const { key, aad } = binding(config, target, row.revision);
        const data = Buffer.from(row.secret, "base64");
        const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
        cipher.setAAD(aad);
        cipher.setAuthTag(data.subarray(12, 28));
        token = Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString("utf8");
      } catch {
        // A bad binding must neither evict siblings nor become a new, writable slot.
        return { id: target.id, revision: row.revision, unavailable: true };
      }
      next.push({ ...target, token });
      return { id: target.id, revision: row.revision };
    });
    profiles.splice(0, profiles.length, ...next);
    return [...catalog, ...unavailable].map(entry => {
      const profile = rows.find(r => r.id === "@" + entry.id);
      if (!profile || configured(config, entry.id)) return entry;
      const token = rows.find(r => r.id === entry.id);
      return {...entry, removalRevision:(token ?? profile).revision};
    });
  };
  const result = (pending.get(config) ?? Promise.resolve()).then(read).catch(error => {
    // Never serve a previous managed credential when the current snapshot is unverifiable.
    const profiles = config.xuiProfiles ?? [];
    profiles.splice(0, profiles.length, ...profiles.filter(p => !p.managedToken));
    throw error;
  });
  pending.set(config, result.then(() => {}, () => {}));
  return result;
}

export async function saveToken(db: PrismaClient, config: AppConfig, target: Profile,
  token: string, previous: string | null, actor: number, services=false) {
  const revision = randomUUID();
  const { key, aad } = binding(config, target, revision);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad);
  const encrypted = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  const secret = Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
  const id = target.id;
  await db.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`xui-token:${id}`}))`;
    if (target.portal && previous === null) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('xui-profile-create'))`;
      const stored = await tx.xuiToken.findMany({where:{id:{startsWith:"@"},secret:{not:retired}}});
      const known = [...(config.xuiTargets ?? []), ...(config.xuiProfiles ?? []).filter(p=>!p.managedToken)];
      for (const record of stored) {
        try { known.push(decodeProfile(config.subscriptionKeyHex!,record)); }
        catch { throw new ApiError("CONFLICT", "Profile unavailable", 409); }
      }
      if (known.length >= 64 || known.some(p=>overlaps(p,target)) ||
          await tx.backend.count({where:{credentialsRef:`xui:${id}`}}))
        throw new ApiError("CONFLICT", "Profile already registered", 409);
      const encoded = encodeProfile(config.subscriptionKeyHex!, target, randomUUID());
      try { decodeProfile(config.subscriptionKeyHex!, encoded); }
      catch { throw new ApiError("INVALID_REQUEST", "Invalid panel settings", 400); }
      if (await tx.xuiToken.count({where:{id:encoded.id,secret:retired}})) {
        await tx.xuiToken.update({where:{id:encoded.id},data:{revision:encoded.revision,secret:encoded.secret}});
      } else await tx.xuiToken.create({data:encoded});
      await recordAudit(tx, {actorType:"admin", actorId:String(actor), action:"xui.profile.create",
        targetType:"profile",targetId:id,success:true});
    }
    const row = await tx.xuiToken.findUnique({ where: { id }, select: { revision: true, secret:true } });
    if ((row && row.secret !== retired ? row.revision : null) !== previous) throw new ApiError("CONFLICT", "Profile changed", 409);
    if (services) {
      if (!row || !target.portal) throw new ApiError("CONFLICT","Profile changed",409);
      const stored = await tx.xuiToken.findUniqueOrThrow({where:{id:"@"+id}});
      const old = decodeProfile(config.subscriptionKeyHex!,stored);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`xui:${id}`}))`;
      if (((old.autoMember && !target.autoMember) || (old.memberBase && old.memberBase!==target.memberBase) || (old.vlessBase && old.vlessBase!==target.vlessBase)) &&
          await tx.backend.count({where:{credentialsRef:`xui:${id}`}}))
        throw new ApiError("CONFLICT","Assigned endpoint cannot change",409);
      const encoded=encodeProfile(config.subscriptionKeyHex!,target,randomUUID());
      await tx.xuiToken.update({where:{id:stored.id},data:{revision:encoded.revision,secret:encoded.secret}});
    }
    if (row) await tx.xuiToken.update({ where: { id }, data: { revision, secret } });
    else await tx.xuiToken.create({ data: { id, revision, secret } });
    await recordAudit(tx, { actorType: "admin", actorId: String(actor), action: services ? "xui.profile.services" : "xui.token",
      targetType: "profile", targetId: id, success: true, metadata: { revision, rotated: previous !== null } });
  });
  // The write and audit are durable. Never encourage another rotation on a read outage.
  const catalog = await refreshTokens(db, config).catch(() => null);
  if (!catalog?.some(p => p.id === id && p.revision === revision && !p.unavailable)) {
    return { revision, activationPending: true };
  }
  return { revision };
}
