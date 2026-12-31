import { directoryFields, directoryVeto } from "./directory-status.js";
import { ApiError } from "../errors.js";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { ClaimsView, Role } from "../types.js";
import type { PolicyDecision } from "./policy.js";
import { evaluateAccess, refreshedRole, resolveRole } from "./policy.js";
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
  opts: { allowedGroups: string[]; roleMap: Record<string, Role>; revision?: string; login?: boolean; requireDirectory?: boolean; membershipStamp?: number | null },
): Promise<IdentityOutcome> {
  // Fail-closed on incomplete snapshots: role and policy only ever
  // see the normalized (deduped, sorted) group list, or [] when the
  // IdP did not deliver a complete claims set.
  const claimedGroups = claims.groupsComplete ? normalizeGroups(claims.groups) : [];

  // One interactive transaction: lookup, create/update, session
  // revocation, group sync, and audit are all-or-nothing.
  return db.$transaction(async (tx) => {
    // Serialize the absent-row case as well as updates. Admin writes use the
    // same row lock; READ COMMITTED refreshes the snapshot after each wait.
    const key = JSON.stringify([claims.issuer, claims.subject]);
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${key}::text, 0))`;
    const issuer_subject = { issuer: claims.issuer, subject: claims.subject };
    const mapping = await tx.externalIdentity.findUnique({ where: { issuer_subject } });
    // During the expand phase only the authoritative identity may log in.
    // Never adopt a missing mapping or overwrite a different account's policy.
    if (mapping) {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${mapping.userId} FOR UPDATE`;
    }
    const existing = mapping
      ? await tx.user.findUniqueOrThrow({ where: { id: mapping.userId }, include:{identities:{select:directoryFields}} })
      : null;
    const enrolling = opts.requireDirectory && (!mapping || mapping.directoryStatus === "UNMANAGED");
    if (enrolling && mapping) {
      await tx.externalIdentity.updateMany({where:{...issuer_subject,userId:mapping.userId,directoryStatus:"UNMANAGED"},
        data:{directoryStatus:"UNKNOWN"}});
    }
    const veto = (existing && directoryVeto(existing.identities)) || (enrolling ? "DIRECTORY_STALE" : null);
    // Alternate login may report a veto, never change the owner's policy or roles.
    if (existing && opts.login && existing.issuer !== claims.issuer && veto &&
        !await tx.user.findUnique({where:{issuer_subject},select:{id:true}}) &&
        await tx.externalIdentity.findFirst({where:{userId:existing.id,issuer:existing.issuer,subject:existing.subject}})) {
      await recordAudit(tx,{actorType:"user",actorId:String(existing.id),targetType:"user",
        targetId:String(existing.id),action:"auth.login.denied",success:false,metadata:{reason:veto}});
      return { userId:existing.id, created:false, role:"USER" as const,
        decision:{allowed:false,reason:"PROFILE_DISABLED" as const,matchedGroup:null} };
    }
    if ((!mapping && await tx.user.findUnique({ where: { issuer_subject }, select: { id: true } })) ||
        (existing && (existing.issuer !== claims.issuer || existing.subject !== claims.subject ||
          existing.externalId !== mapping?.directoryObjectId))) {
      throw new ApiError("CONFLICT", "Identity mapping requires review", 409);
    }

    // A cached account status cannot authorize new group grants. Recheck the
    // observation under the owner lock: another poll may have revoked a role.
    let groups = claimedGroups;
    if (opts.membershipStamp !== undefined) {
      const current = await tx.externalIdentity.findUnique({where:{issuer_subject},
        select:{checkedAt:true,userId:true,detachedAt:true}});
      if (!current || current.detachedAt || current.userId !== existing?.id)
        throw new ApiError("CONFLICT", "Directory binding changed", 409);
      if (opts.membershipStamp === null || current.checkedAt?.getTime() !== opts.membershipStamp) {
        const links = await tx.userGroup.findMany({where:{userId:current.userId,group:{providerId:claims.issuer}},
          select:{group:{select:{name:true}}}});
        const retained = new Set(links.map(link => link.group.name));
        groups = claimedGroups.filter(name => retained.has(name));
      }
    }
    const mappedRole = resolveRole(groups, opts.roleMap);
    const decision: PolicyDecision = veto
      ? {allowed:false, reason:"PROFILE_DISABLED", matchedGroup:null}
      : evaluateAccess({
      claims: { groups, active: claims.active },
      adminBlocked: existing?.adminBlocked ?? false,
      allowedGroups: opts.allowedGroups,
    });

    const roles = refreshedRole(veto ? "USER" : mappedRole, decision.allowed, existing?.adminBaseRole ?? null);
    const { role } = roles;
    async function finish(userId: number, created: boolean) {
      if (opts.login && !decision.allowed) {
        await recordAudit(tx, {
          actorType: "user", actorId: String(userId), action: "auth.login.denied",
          targetType: "user", targetId: String(userId), success: false,
          metadata: { created, reason: decision.reason, matchedGroup: decision.matchedGroup },
        });
      }
      return { userId, created, decision, role: veto ? "USER" as const : role };
    }

    if (existing === null) {
      const user = await tx.user.create({
        data: {
          issuer: claims.issuer,
          subject: claims.subject,
          externalId: claims.externalId ?? null,
          identities: { create: { ...issuer_subject, directoryObjectId: claims.externalId ?? null,
            directoryStatus: opts.requireDirectory ? "UNKNOWN" : "UNMANAGED" } },
          displayName: claims.displayName,
          email: claims.email ?? null,
          role: veto ? "USER" : role,
          policyRevision: opts.revision ?? null,
          enabledByPolicy: decision.allowed,
          status: decision.allowed ? "PROVISIONING" : "DISABLED",
          disabledReason: veto ?? decision.reason,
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

      return finish(user.id, true);
    }

    if (claims.externalId !== undefined && claims.externalId !== existing.externalId) {
      if (existing.externalId !== null) {
        throw new ApiError("CONFLICT", "Directory binding requires review", 409);
      }
      await tx.externalIdentity.update({
        where: { issuer_subject, userId: existing.id },
        data: { directoryObjectId: claims.externalId },
      });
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
        ? (existing.status === "REVOKE_PENDING" ? "REVOKE_PENDING" : "DISABLED")
        : existing.status === "ACTIVE" || existing.status === "REVOKE_PENDING"
          ? existing.status
          : "PROVISIONING";

    const disabledReason = existing.adminBlocked
      ? "admin.block"
      : veto ?? decision.reason;

    // Never overwrite a concurrent administrative block with stale login data.
    const user = await tx.user.update({
      where: { id: existing.id, adminBlocked: existing.adminBlocked },
      data: {
        displayName: claims.displayName,
        email: claims.email ?? null,
        externalId: claims.externalId ?? existing.externalId,
        ...roles,
        policyRevision: opts.revision ?? null,
        enabledByPolicy: decision.allowed,
        status: nextStatus,
        disabledReason,
        lastSeenAt: new Date(),
      },
    });

    // Revoke web sessions whenever the user is no longer eligible
    // (covers policy denial, incl. incomplete claims).
    let jobsEnqueued = 0;
    if (!isWebEligible(user) || existing.policyRevision !== user.policyRevision || existing.role !== role) {
      await tx.session.deleteMany({ where: { userId: user.id } });
    }
    if (!isWebEligible(user)) {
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

    return finish(existing.id, false);
  }).catch((err: unknown) => {
    if (err instanceof Prisma.PrismaClientKnownRequestError &&
        (err.code === "P2025" || err.code === "P2034" ||
          (err.code === "P2002" && Array.isArray(err.meta?.target) &&
            err.meta.target.join(",") === "issuer,subject"))) {
      throw new ApiError("CONFLICT", "Identity changed; restart login", 409, true);
    }
    throw err;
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
