import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { AppConfig } from "../config.js";
import { ApiError } from "../errors.js";
import type { Profile } from "./xui-policy.js";
import { recordAudit } from "./audit.js";

function binding(config: AppConfig, target: Profile, revision: string) {
  if (!config.subscriptionKeyHex) throw Error("Missing token encryption key");
  const key = Buffer.from(hkdfSync("sha256", Buffer.from(config.subscriptionKeyHex, "hex"),
    Buffer.from(target.key, "hex"), "portal/xui-token/v1", 32));
  const aad = Buffer.from(JSON.stringify([target.id, target.guid, target.base, target.subBase, revision]));
  return { key, aad };
}

// Serialize reads per process so a delayed refresh never reinstalls an older token.
const pending = new WeakMap<AppConfig, Promise<void>>();
export async function refreshTokens(db: PrismaClient, config: AppConfig) {
  const targets = config.xuiTargets ?? [];
  if (!targets.length) return [];
  const read = async () => {
    const rows = await db.xuiToken.findMany({ where: { id: { in: targets.map(p => p.id) } } });
    const profiles = config.xuiProfiles ??= [];
    const next = profiles.filter(p => !p.managedToken);
    const catalog = targets.map(target => {
      const row = rows.find(r => r.id === target.id);
      if (!row) return { id: target.id, revision: null };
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
    return catalog;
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
  token: string, previous: string | null, actor: number) {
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
    const row = await tx.xuiToken.findUnique({ where: { id }, select: { revision: true } });
    if ((row?.revision ?? null) !== previous) throw new ApiError("CONFLICT", "Profile changed", 409);
    if (row) await tx.xuiToken.update({ where: { id }, data: { revision, secret } });
    else await tx.xuiToken.create({ data: { id, revision, secret } });
    await recordAudit(tx, { actorType: "admin", actorId: String(actor), action: "xui.token",
      targetType: "profile", targetId: id, success: true, metadata: { revision, rotated: !!row } });
  });
  // The write and audit are durable. Never encourage another rotation on a read outage.
  const catalog = await refreshTokens(db, config).catch(() => null);
  if (!catalog?.some(p => p.id === id && p.revision === revision && !p.unavailable)) {
    return { revision, activationPending: true };
  }
  return { revision };
}
