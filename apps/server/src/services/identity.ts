import type { PrismaClient } from "@prisma/client";
import type { ClaimsView, Role } from "../types.js";
import type { PolicyDecision } from "./policy.js";
import { evaluateAccess, resolveRole } from "./policy.js";
import { recordAudit } from "./audit.js";

export interface IdentityOutcome {
  userId: number;
  created: boolean;
  decision: PolicyDecision;
  role: Role;
}

/**
 * Find-or-create by stable identity (issuer + subject) (§6, §12).
 * - Email changes never create a new user.
 * - Repeated logins never duplicate the user or its groups.
 * - Local admin blocks are sticky: IdP resync cannot un-block (§13).
 */
export async function findOrCreateUser(
  db: PrismaClient,
  claims: ClaimsView,
  opts: { allowedGroups: string[]; roleMap: Record<string, Role> },
): Promise<IdentityOutcome> {
  const existing = await db.user.findFirst({
    where: { issuer: claims.issuer, subject: claims.subject },
  });

  const role = resolveRole(claims.groups, opts.roleMap);
  const decision = evaluateAccess({
    claims,
    adminBlocked: existing?.adminBlocked ?? false,
    allowedGroups: opts.allowedGroups,
  });

  if (existing === null) {
    const user = await db.user.create({
      data: {
        issuer: claims.issuer,
        subject: claims.subject,
        externalId: claims.externalId ?? null,
        displayName: claims.displayName,
        email: claims.email ?? null,
        role,
        enabledByPolicy: decision.allowed,
        status: decision.allowed ? "PROVISIONING" : "DISABLED",
        disabledReason: decision.reason,
        lastSeenAt: new Date(),
      },
    });

    await syncGroups(db, user.id, claims.issuer, claims.groups);

    await recordAudit(db, {
      actorType: "system",
      actorId: String(user.id),
      action: "user.created",
      targetType: "user",
      targetId: String(user.id),
      success: true,
      metadata: {
        created: true,
        matchedGroup: decision.matchedGroup,
        reason: decision.reason,
      },
    });

    return { userId: user.id, created: true, decision, role };
  }

  // Existing user: refresh display attributes + re-evaluate policy.
  const displayChanged =
    existing.displayName !== claims.displayName ||
    (existing.email ?? null) !== (claims.email ?? null) ||
    existing.role !== role ||
    (claims.externalId !== undefined && existing.externalId !== claims.externalId);

  const nextStatus = existing.adminBlocked
    ? "BLOCKED"
    : !decision.allowed
      ? "DISABLED"
      : existing.status === "ACTIVE" || existing.status === "REVOKE_PENDING"
        ? existing.status
        : "PROVISIONING";

  const disabledReason = existing.adminBlocked
    ? "admin.block"
    : decision.reason;

  await db.user.update({
    where: { id: existing.id },
    data: {
      displayName: claims.displayName,
      email: claims.email ?? null,
      externalId: claims.externalId ?? existing.externalId,
      role,
      enabledByPolicy: decision.allowed,
      status: nextStatus,
      disabledReason,
      lastSeenAt: new Date(),
    },
  });

  await syncGroups(db, existing.id, claims.issuer, claims.groups);

  if (displayChanged || nextStatus !== existing.status) {
    await recordAudit(db, {
      actorType: "system",
      actorId: String(existing.id),
      action: "identity.updated",
      targetType: "user",
      targetId: String(existing.id),
      success: true,
      metadata: {
        emailChanged:
          (existing.email ?? null) !== (claims.email ?? null),
        statusFrom: existing.status,
        statusTo: nextStatus,
        matchedGroup: decision.matchedGroup,
      },
    });
  }

  return { userId: existing.id, created: false, decision, role };
}

async function syncGroups(
  db: PrismaClient,
  userId: number,
  providerId: string,
  groupNames: string[],
): Promise<void> {
  for (const name of groupNames) {
    const existingGroup = await db.group.findFirst({
      where: { providerId, name },
    });
    const group =
      existingGroup ??
      (await db.group.create({
        data: { providerId, name, purpose: null },
      }));

    const existingMembership = await db.userGroup.findFirst({
      where: { userId, groupId: group.id },
    });
    if (existingMembership === null) {
      await db.userGroup.create({ data: { userId, groupId: group.id } });
    }
  }
}