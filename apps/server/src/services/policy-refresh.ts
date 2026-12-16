import type { PrismaClient } from "@prisma/client";
import { type AppConfig, parseCsvList, parseRoleMap } from "../config.js";
import { evaluateAccess, policyRevision, resolveRole } from "./policy.js";
import { enqueueSuspensions } from "./outbox.js";
import { recordAudit } from "./audit.js";
import { isWebEligible } from "./session.js";

/** Before listen. Never reactivate denied users from a stored snapshot. */
export async function refreshPolicies(db: PrismaClient, cfg: AppConfig) {
  const revision = policyRevision(cfg);
  const allowedGroups = parseCsvList(cfg.vpnAllowedGroups);
  const roles = parseRoleMap(cfg.groupRoleMap);
  let after = 0;
  for (;;) {
    const page = await db.user.findMany({
      where: { id: { gt: after }, enabledByPolicy: true,
        OR: [{policyRevision: null}, {policyRevision: {not: revision}}] },
      select: {id: true}, take: 100, orderBy: {id: "asc"},
    });
    if (!page.length) return;
    for (const {id} of page) {
      after = id;
      await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${id} FOR UPDATE`;
        const user = await tx.user.findUnique({where: {id}, include: {
          groups: {where: {group: {providerId: cfg.oidcIssuerUrl}}, include: {group: true}},
        }});
        if (!user?.enabledByPolicy || user.policyRevision === revision) return;
        const trusted = isWebEligible(user) && user.issuer === cfg.oidcIssuerUrl &&
          user.policyRevision !== null && /^[a-f0-9]{64}:[a-f0-9]{64}$/.test(user.policyRevision) &&
          user.policyRevision.split(":")[0] === revision.split(":")[0];
        const groups = user.groups.map(link => link.group.name);
        const {allowed} = evaluateAccess({claims: {groups, active: trusted},
          adminBlocked: user.adminBlocked, allowedGroups});
        await tx.session.deleteMany({where: {userId: id}});
        await tx.user.update({where: {id}, data: {
          policyRevision: revision, enabledByPolicy: allowed,
          role: allowed ? resolveRole(groups, roles) : "USER",
          ...(!allowed && {disabledReason: "REAUTH_REQUIRED",
            status: user.adminBlocked ? "BLOCKED" : user.status === "REVOKE_PENDING" ? "REVOKE_PENDING" : "DISABLED"}),
        }});
        const jobsEnqueued = allowed ? 0 : (await enqueueSuspensions(tx, id)).jobsEnqueued;
        await recordAudit(tx, {actorType: "system", action: "policy.refreshed", targetType: "user",
          targetId: String(id), success: true, metadata: {allowed, jobsEnqueued}});
      });
    }
  }
}
