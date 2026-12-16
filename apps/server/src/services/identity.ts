import type { Prisma, PrismaClient } from "@prisma/client";
import type { ClaimsView, Role } from "../types.js";
import type { PolicyDecision } from "./policy.js";
import { evaluateAccess, resolveRole } from "./policy.js";
import { enqueueSuspensions } from "./outbox.js";
import { isWebEligible } from "./session.js";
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
 * - Incomplete claims are fail-closed: groups normalize to [],
 *   access is denied, sessions revoked, memberships never synced.
 * - Complete claims replace this user's issuer-scoped memberships
 *   as a full snapshot: deduped, sorted, batched; groups are never
 *   deleted, and stale memberships for this user are removed.
 */
export async function findOrCreateUser(
  db: PrismaClient,
  claims: ClaimsView,
  opts: { allowedGroups: string[]; roleMap: Record<string, Role> },
): Promise<IdentityOutcome> {
  // Fail-closed on incomplete snapshots: role and policy only ever
  // see the normalized (deduped, sorted) group list, or [] when the
  // IdP did not deliver a complete claims set.
  const groups = claims.groupsComplete ? normalizeGroups(claims.groups) : [];
  const role = resolveRole(groups, opts.roleMap);

  // One interactive transaction: lookup, create/update, session
  // revocation, group sync, and audit are all-or-nothing.
  return db.$transaction(async (tx) => {
    const existing = await tx.user.findFirst({
      where: { issuer: claims.issuer, subject: claims.subject },
    });

    const decision = evaluateAccess({
      claims: { groups, active: claims.active },
      adminBlocked: existing?.adminBlocked ?? false,
      allowedGroups: opts.allowedGroups,
    });

    if (existing === null) {
      const user = await tx.user.create({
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

      // Never write partial group state from an incomplete snapshot.
      if (claims.groupsComplete) {
        await syncGroups(tx, user.id, claims.issuer, groups);
      }

      await recordAudit(tx, {
        actorType: "system",
        actorId: String(user.id),
        action: "user.created",
        targetType: "user",
        targetId: String(user.id),
        success: true,
        metadata: {
          created: true,
          groupsComplete: claims.groupsComplete,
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

    // Never overwrite a concurrent administrative block with stale login data.
    const user = await tx.user.update({
      where: { id: existing.id, adminBlocked: existing.adminBlocked },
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

    // Revoke web sessions whenever the user is no longer eligible
    // (covers policy denial, incl. incomplete claims).
    let jobsEnqueued = 0;
    if (!isWebEligible(user)) {
      await tx.session.deleteMany({ where: { userId: user.id } });
      jobsEnqueued = (await enqueueSuspensions(tx, user.id)).jobsEnqueued;
    }

    // Incomplete snapshots never touch memberships; full snapshots
    // replace this user's links within this issuer only.
    if (claims.groupsComplete) {
      await syncGroups(tx, user.id, claims.issuer, groups);
    }

    if (jobsEnqueued || displayChanged || nextStatus !== existing.status) {
      await recordAudit(tx, {
        actorType: "system",
        actorId: String(existing.id),
        action: "identity.updated",
        targetType: "user",
        targetId: String(existing.id),
        success: true,
        metadata: {
          emailChanged:
            (existing.email ?? null) !== (claims.email ?? null),
          jobsEnqueued,
          statusFrom: existing.status,
          statusTo: nextStatus,
          matchedGroup: decision.matchedGroup,
        },
      });
    }

    return { userId: existing.id, created: false, decision, role };
  });
}

/** Dedupe and sort group names for stable policy input and batch sync. */
function normalizeGroups(names: string[]): string[] {
  return Array.from(new Set(names)).sort();
}

/**
 * Full-snapshot group sync (§12), scoped to one user + one issuer:
 * - Groups are created if missing (batched, skipDuplicates); never deleted.
 * - Membership rows are inserted in batch (skipDuplicates on the
 *   composite PK).
 * - Stale memberships of THIS user in THIS issuer's groups are removed,
 *   so an empty snapshot clears all of this user's issuer-scoped links.
 */
async function syncGroups(
  tx: Prisma.TransactionClient,
  userId: number,
  providerId: string,
  names: string[],
): Promise<void> {

  if (names.length > 0) {
    await tx.group.createMany({
      data: names.map((name) => ({ providerId, name, purpose: null })),
      skipDuplicates: true,
    });
    const groups = await tx.group.findMany({
      where: { providerId, name: { in: names } },
      select: { id: true },
    });
    await tx.userGroup.createMany({
      data: groups.map(({ id }) => ({ userId, groupId: id })),
      skipDuplicates: true,
    });
  }

  // Remove this user's memberships in issuer groups absent from the
  // snapshot. Other users' memberships and the groups themselves remain.
  await tx.userGroup.deleteMany({
    where: {
      userId,
      group: { providerId, name: { notIn: names } },
    },
  });
}