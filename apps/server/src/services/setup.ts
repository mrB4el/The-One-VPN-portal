import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { LOCAL_ISSUER, LOCAL_REVISION, loadConfig, parseCsvList, type AppConfig } from "../config.js";

export const adminIdentity = { issuer: LOCAL_ISSUER, subject: "admin" };
const singleton = { where: { id: 1 } };

function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (err, key) => err ? reject(err) : resolve(key));
  });
}

export async function passwordDigest(password: string) {
  const salt = randomBytes(16).toString("hex");
  const key = await derive(password, salt);
  return `s1:${salt}:${key.toString("hex")}`;
}

export async function setupAdmin(db: PrismaClient, password?: string) {
  await db.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('portal.bootstrap.admin'))`;
    const user = await tx.user.findUnique({ where: { issuer_subject: adminIdentity } });
    if (!user) await tx.user.create({ data: {
      ...adminIdentity, displayName: "admin", role: "ADMIN", status: "ACTIVE",
      enabledByPolicy: true, policyRevision: LOCAL_REVISION, identities: { create: adminIdentity },
    } });
    else if (user.role !== "ADMIN" || user.policyRevision !== LOCAL_REVISION)
      throw new Error("Reserved admin identity conflict");
  });
  const row = await db.portalSetup.findUniqueOrThrow(singleton);
  if (row.passwordHash) return true;
  if (!password || password.trim().length < 16 || password.length > 256 || /^set /i.test(password)) return false;
  await db.portalSetup.updateMany({ where: { id: 1, passwordHash: null },
    data: { passwordHash: await passwordDigest(password) } });
  return true;
}

export async function authenticate(db: PrismaClient, password: string) {
  const { passwordHash } = await db.portalSetup.findUniqueOrThrow(singleton);
  const m = /^s1:([a-f0-9]{32}):([a-f0-9]{64})$/.exec(passwordHash ?? "");
  if (!m || !timingSafeEqual(await derive(password, m[1]!), Buffer.from(m[2]!, "hex"))) return null;
  const user = await db.user.findFirst({ where: { ...adminIdentity, role: "ADMIN", policyRevision: LOCAL_REVISION }, select: { id: true } });
  return user && { id: user.id, passwordHash };
}

export const settingsSchema = z.object({
  issuer: z.string().trim().max(1024).url().refine(value => {
    if (!URL.canParse(value)) return false;
    const u = new URL(value);
    return u.protocol === "https:" && !u.username && !u.password && !/[?#\\\s]/.test(value);
  }),
  clientId: z.string().trim().min(1).max(256),
  scopes: z.string().trim().max(512).refine(v => v.split(/\s+/).includes("openid")),
  groupsClaim: z.string().trim().min(1).max(128),
  allowedGroups: z.string().max(4096),
  roleMap: z.string().max(4096).refine(v => parseCsvList(v).every(x => /^[^:]+:(USER|OPERATOR|ADMIN)$/i.test(x))),
}).strict();
type Settings = z.infer<typeof settingsSchema>;

function encryption(key: string, settings: Settings) {
  return {
    key: Buffer.from(hkdfSync("sha256", Buffer.from(key, "hex"), "", "portal/oidc/v1", 32)),
    aad: Buffer.from(JSON.stringify([settings.issuer, settings.clientId])),
  };
}

export function sealSecret(key: string, settings: Settings, secret: string) {
  const material = encryption(key, settings);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", material.key, iv);
  cipher.setAAD(material.aad);
  const body = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

function openSecret(key: string | undefined, settings: Settings, secret: string) {
  if (!key) throw new Error("SUBSCRIPTION_KEY_HEX required for stored OIDC credentials");
  const bytes = Buffer.from(secret, "base64");
  const material = encryption(key, settings);
  const cipher = createDecipheriv("aes-256-gcm", material.key, bytes.subarray(0, 12));
  cipher.setAAD(material.aad);
  cipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString("utf8");
}

import { refreshPanels } from "../providers/panels/configuration.js";
export async function runtimeConfig(db: PrismaClient, env: NodeJS.ProcessEnv = process.env): Promise<AppConfig> {
  const config = await identityConfig(db, env);
  await refreshPanels(db, config);
  return config;
}

async function identityConfig(db: PrismaClient, env: NodeJS.ProcessEnv): Promise<AppConfig> {
  if (env.OIDC_ISSUER_URL || env.OIDC_CLIENT_ID || env.OIDC_CLIENT_SECRET) return loadConfig(env);
  const row = await db.portalSetup.findUniqueOrThrow(singleton);
  if (!row.settings) return loadConfig(env);
  const p = settingsSchema.parse(row.settings);
  const config = loadConfig({ ...env, OIDC_ISSUER_URL: p.issuer, OIDC_CLIENT_ID: p.clientId,
    OIDC_SCOPES: p.scopes, OIDC_GROUPS_CLAIM: p.groupsClaim,
    VPN_ALLOWED_GROUPS: p.allowedGroups, GROUP_ROLE_MAP: p.roleMap });
  if (row.secret) config.oidcClientSecret = openSecret(config.subscriptionKeyHex, p, row.secret);
  return { ...config, databaseOidcRevision: row.revision };
}
