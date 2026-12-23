import { requireLogin } from "./provider-preferences.js";
import { directoryFields, directoryVeto } from "./directory-status.js";
import type { PanelModules } from "../providers/panels/modules.js";
import { recordAudit } from "./audit.js";
import { randomUUID, randomBytes, timingSafeEqual } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { ApiError } from "../errors.js";

export interface CreatedSession {
  id: string;
  csrfToken: string;
  expiresAt: Date;
}

/** Fields required for web eligibility checks (SEC-002 shared helper). */
export interface EligibilityFields {
  enabledByPolicy: boolean;
  adminBlocked: boolean;
  status: string;
}

/**
 * A user may hold web sessions only when policy-enabled, not admin-blocked,
 * and in an active or provisioning lifecycle state.
 */
export function isWebEligible(u: EligibilityFields): boolean {
  return (
    u.enabledByPolicy &&
    !u.adminBlocked &&
    (u.status === "ACTIVE" || u.status === "PROVISIONING")
  );
}

export async function createSession(
  db: PrismaClient,
  userId: number,
  ttlSeconds: number,
  login?: { verifiedHash?: string; provider?: import("../config.js").ProviderConfig; planLogin?: PanelModules["planLogin"]; revision: string; sourceRevision?: string; created: boolean; matchedGroup: string | null; alternate?: {issuer:string;subject:string;directoryObjectId:string} },
): Promise<CreatedSession> {
  const id = randomUUID();
  const csrfToken = randomBytes(32).toString("hex");
  let expiresAt = new Date();

  const issued = await db.$transaction(async (tx) => {
    // Lock the user row so concurrent admin policy writes cannot race the check.
    const locked = await tx.$queryRaw<
      (EligibilityFields & {policyRevision: string | null;issuer: string;lastSeenAt: Date | null})[]
    >`SELECT "lastSeenAt", "policyRevision", "issuer", "enabledByPolicy", "adminBlocked", "status" FROM "User" WHERE id = ${userId} FOR UPDATE`;

    // A concurrent password change may have revoked sessions since authentication.
    if (login?.verifiedHash && !await tx.portalSetup.count({ where: { id: 1, passwordHash: login.verifiedHash } }))
      throw new ApiError("FORBIDDEN", "Login failed", 403);
    if (login?.provider) await requireLogin(tx, login.provider, true);
    // Serialize issuance with policy changes, including logins already in flight.
    const [policy] = await tx.$queryRaw<{ limitSeconds: number | null }[]>`
      SELECT "limitSeconds" FROM "SessionPolicy" WHERE id = 1 FOR SHARE`;
    if (!policy) throw new Error("Missing session policy");
    const lifetime = Math.min(ttlSeconds, policy.limitSeconds ?? ttlSeconds);
    expiresAt = new Date(Date.now() + lifetime * 1000);
    const user = locked[0];
    const alternate = login?.alternate;
    // A stale primary confirmation denies through the common audit path (#7).
    let confirmed = true;
    if (alternate) {
      const limit = Number(user?.lastSeenAt ?? 0) + lifetime * 1000;
      if (!user?.lastSeenAt || limit <= Date.now()) confirmed = false;
      else expiresAt = new Date(Math.min(+expiresAt,limit));
    }
    const linked = !alternate || !!await tx.externalIdentity.findFirst({where:{
      ...alternate,userId,detachedAt:null,directoryStatus:"ACTIVE",user:{role:"USER",issuer:{not:alternate.issuer}},
    }});
    const allowed = linked && confirmed && !!user && isWebEligible(user) && (!login || user.policyRevision === login.revision) &&
      !directoryVeto(await tx.externalIdentity.findMany({where:{userId},select:directoryFields}));
    if (allowed) {
      if (!alternate) await login?.planLogin?.(tx, userId);
      // Provenance (REVIEW-003 №2): which provider issued this session and
      // its policy revision at issuance, so rotation/removal invalidates it.
      await tx.session.create({ data: { id, userId, csrfToken, expiresAt,
        sourceIssuer: login ? (alternate?.issuer ?? user?.issuer ?? null) : null,
        sourceRevision: login ? (login.sourceRevision ?? login.revision) : null } });
    }
    if (login) {
      await recordAudit(tx, {
        actorType: "user", actorId: String(userId), targetType: "user", targetId: String(userId),
        action: allowed ? "auth.login" : "auth.login.denied", success: allowed,
        metadata: { created: login.created, matchedGroup: login.matchedGroup,
          reason: allowed ? null : "SESSION_INELIGIBLE" },
      });
    }
    return allowed;
  });
  if (!issued) throw new ApiError("FORBIDDEN", "Session not allowed", 403);

  return { id, csrfToken, expiresAt };
}

export interface LoadedSession {
  sessionId: string;
  csrfToken: string;
  expiresAt: Date;
  userId: number;
  displayName: string;
  email: string | null;
  role: string;
  status: string;
}

export async function getSession(
  db: PrismaClient,
  sessionId: string | undefined,
  revision?: string | ReadonlyMap<string,string>,
): Promise<LoadedSession | null> {
  if (!sessionId) return null;
  const row = await db.session.findUnique({
    where: { id: sessionId },
    include: { user: {include:{identities:{select:directoryFields}}} },
  });
  if (row === null) return null;
  // Provenance (REVIEW-003 №2): a session inherited from a secondary
  // provider is validated against that provider's current revision.
  const sourced = row.sourceRevision !== null && row.sourceIssuer !== null;
  const expected = typeof revision === "string" ? revision
    : revision?.get(sourced ? row.sourceIssuer! : row.user.issuer);
  const stored = sourced ? row.sourceRevision : row.user.policyRevision;
  if ((revision !== undefined && stored !== expected) ||
      row.expiresAt.getTime() <= Date.now() || !isWebEligible(row.user) || directoryVeto(row.user.identities)) {
    await db.session.deleteMany({ where: { id: sessionId } });
    return null;
  }
  return {
    sessionId: row.id,
    csrfToken: row.csrfToken,
    expiresAt: row.expiresAt,
    userId: row.user.id,
    displayName: row.user.displayName,
    email: row.user.email,
    role: row.user.role,
    status: row.user.status,
  };
}

export async function destroySession(
  db: PrismaClient,
  sessionId: string,
): Promise<void> {
  await db.session.deleteMany({ where: { id: sessionId } });
}

/**
 * Logout (REVIEW-003 №6): serialize with owner-locked writers (policy
 * refresh, identity link) by locking the owner row first, then the
 * session row. Audits only a successful delete, exactly once.
 */
export async function logoutSession(
  db: PrismaClient,
  sessionId: string,
  userId: number,
): Promise<boolean> {
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
    const locked = await tx.$queryRaw<{id:string}[]>`SELECT id FROM "Session" WHERE id = ${sessionId}::uuid FOR UPDATE`;
    const deleted = locked.length > 0 ? await tx.session.deleteMany({ where: { id: sessionId } }) : { count: 0 };
    if (deleted.count > 0) await recordAudit(tx, {
      actorType: "user", actorId: String(userId), action: "auth.logout", success: true,
    });
    return deleted.count > 0;
  });
}

export async function purgeExpiredSessions(db: PrismaClient): Promise<number> {
  const result = await db.session.deleteMany({
    where: { expiresAt: { lte: new Date() } },
  });
  return result.count;
}

/** Constant-time CSRF token comparison (length-safe). */
export function csrfMatches(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}
