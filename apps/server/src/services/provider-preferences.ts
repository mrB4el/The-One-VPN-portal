import { createHash } from "node:crypto";
import type { Prisma, ProviderPreference } from "@prisma/client";
import { parseRoleMap, type ProviderConfig } from "../config.js";
import { ApiError } from "../errors.js";

export function registration(p: ProviderConfig) {
  return createHash("sha256").update(JSON.stringify([p.id, p.oidcIssuerUrl, p.oidcClientId])).digest("hex");
}

export function protectedLogin(p: ProviderConfig) {
  return p.id === "default" || Object.values(parseRoleMap(p.groupRoleMap)).includes("ADMIN");
}

export async function preferences(db: Prisma.TransactionClient, entries: ProviderConfig[]) {
  const rows = await db.providerPreference.findMany({ where: { registration: { in: entries.map(registration) } } });
  const byKey = new Map(rows.map(row => [row.registration, row]));
  return entries.map(p => preference(p, byKey.get(registration(p))));
}

export function preference(p: ProviderConfig, row?: ProviderPreference | null) {
  return {
    id: p.id, label: row?.label ?? "", revision: row?.revision ?? registration(p),
    paused: !protectedLogin(p) && !!row?.paused,
  };
}

export async function requireLogin(db: Prisma.TransactionClient, p: ProviderConfig, issuing = false) {
  if (protectedLogin(p)) return;
  const key = registration(p);
  // Shared lock also covers the first write, when no preference row exists yet.
  if (issuing) await db.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext(${key}))`;
  const row = await db.providerPreference.findUnique({ where: { registration: key } });
  if (row?.paused) throw new ApiError("AUTH_FAILED", "Login is paused", 403);
}
