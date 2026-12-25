import { createHash } from "node:crypto";
import { LOCAL_ISSUER, LOCAL_REVISION, providers, type ProviderConfig, type AppConfig } from "../config.js";
import type { Role } from "../types.js";

export type PolicyReason =
  | "PROFILE_DISABLED"
  | "IDENTITY_INACTIVE"
  | "NO_VPN_GROUP"
  | "LOCALLY_BLOCKED"
  | null;

export interface PolicyDecision {
  allowed: boolean;
  reason: PolicyReason;
  matchedGroup: string | null;
}

/**
 * Access policy (§6): VPN access requires ALL of
 *  - account active in the IdP
 *  - membership in a configured allowed group
 *  - no local administrative block
 * Fail-closed everywhere: empty allowedGroups config admits nobody.
 */
export function evaluateAccess(input: {
  claims: { groups: string[]; active: boolean };
  adminBlocked: boolean;
  allowedGroups: string[];
}): PolicyDecision {
  const { claims, adminBlocked, allowedGroups } = input;

  if (!claims.active) {
    return { allowed: false, reason: "IDENTITY_INACTIVE", matchedGroup: null };
  }
  if (adminBlocked) {
    return { allowed: false, reason: "LOCALLY_BLOCKED", matchedGroup: null };
  }
  if (allowedGroups.length === 0) {
    return { allowed: false, reason: "NO_VPN_GROUP", matchedGroup: null };
  }

  const matchedGroup =
    allowedGroups.find((g) => claims.groups.includes(g)) ?? null;

  if (matchedGroup === null) {
    return { allowed: false, reason: "NO_VPN_GROUP", matchedGroup: null };
  }
  return { allowed: true, reason: null, matchedGroup };
}

/** Highest role wins: ADMIN > OPERATOR > USER. */
export function resolveRole(
  groups: string[],
  roleMap: Record<string, Role>,
): Role {
  let role: Role = "USER";
  for (const group of groups) {
    const mapped = roleMap[group];
    if (mapped === undefined) continue;
    if (mapped === "ADMIN") role = "ADMIN";
    else if (mapped === "OPERATOR" && role === "USER") role = "OPERATOR";
  }
  return role;
}

/** Change the domain tag when semantics change, even if env values do not. */
export function policyRevisions(cfg: AppConfig) {
  // Every provider — including linkOnly secondaries — so sessions with
  // provenance (REVIEW-003 №2) can be validated against their source.
  return new Map(providers(cfg).map(p => [p.oidcIssuerUrl, policyRevision(p)])).set(LOCAL_ISSUER, LOCAL_REVISION);
}

export function policyRevision(cfg: AppConfig | ProviderConfig): string {
  const hash = (values: string[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
  const source = hash(["claims-v1", cfg.oidcIssuerUrl, cfg.oidcClientId, cfg.oidcGroupsClaim, cfg.oidcScopes]);
  return `${source}:${hash(["policy-v1", cfg.vpnAllowedGroups, cfg.groupRoleMap])}`;
}

// A local grant never overrides eligibility. Drop it when access is denied
// or the IdP itself becomes authoritative for ADMIN (no dormant elevation).
export function refreshedRole(base: Role, allowed: boolean, previous: Role | null) {
  return allowed && previous != null && base !== "ADMIN"
    ? { role: "ADMIN" as const, adminBaseRole: base }
    : { role: base, adminBaseRole: null };
}
