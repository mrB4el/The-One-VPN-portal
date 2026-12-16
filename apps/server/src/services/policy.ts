import type { Role } from "../types.js";

export type PolicyReason =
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