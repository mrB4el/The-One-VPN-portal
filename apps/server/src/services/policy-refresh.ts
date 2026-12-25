import { directoryFields, directoryVeto } from "./directory-status.js";
import type { PrismaClient } from "@prisma/client";
import { LOCAL_ISSUER, LOCAL_REVISION, type AppConfig, providers, parseCsvList, parseRoleMap } from "../config.js";
import { evaluateAccess, policyRevision, refreshedRole, resolveRole } from "./policy.js";
import { enqueueSuspensions } from "./outbox.js";
import { recordAudit } from "./audit.js";
import { isWebEligible } from "./session.js";

/** Before listen. Never reactivate denied users from a stored snapshot. */
export async function refreshPolicies(db: PrismaClient, cfg: AppConfig) {
  const policies = new Map(providers(cfg).filter(p => !p.linkOnly).map(p => [p.oidcIssuerUrl, {
    revision: policyRevision(p), allowedGroups: parseCsvList(p.vpnAllowedGroups),
    roles: parseRoleMap(p.groupRoleMap),
  }]));

  // Provenance sweep (REVIEW-003 №2): sessions issued through a secondary
  // provider do not survive a rotation or removal of that provider.
  const sources = new Map(providers(cfg).map(p => [p.oidcIssuerUrl, policyRevision(p)])).set(LOCAL_ISSUER, LOCAL_REVISION);
  const sourced = await db.session.findMany({
    where: { sourceRevision: { not: null } },
    select: { id: true, sourceIssuer: true, sourceRevision: true },
  });
  const stale = sourced.filter(s => sources.get(s.sourceIssuer ?? "") !== s.sourceRevision).map(s => s.id);
  if (stale.length > 0) await db.session.deleteMany({ where: { id: { in: stale } } });

  let after = 0;
  for (;;) {
    const page = await db.user.findMany({
      where: { id: { gt: after }, issuer: { not: LOCAL_ISSUER }, enabledByPolicy: true },
      select: {id: true, issuer: true, policyRevision: true}, take: 100, orderBy: {id: "asc"},
    });
    if (!page.length) return;
    for (const {id, issuer, policyRevision: stored} of page) {
      after = id;
      const policy = policies.get(issuer);
      if (policy && stored === policy.revision) continue;
      const {revision, allowedGroups, roles} = policy ?? {revision:null, allowedGroups:[], roles:{}};
      await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${id} FOR UPDATE`;
        const user = await tx.user.findUnique({where: {id}, include: {
          identities: {select:directoryFields},
          groups: {where: {group: {providerId: issuer}}, include: {group: true}},
        }});
        if (!user?.enabledByPolicy || (policy && user.policyRevision === revision)) return;
        const trusted = !directoryVeto(user.identities) && revision !== null && isWebEligible(user) && user.issuer === issuer &&
          user.policyRevision !== null && /^[a-f0-9]{64}:[a-f0-9]{64}$/.test(user.policyRevision) &&
          user.policyRevision.split(":")[0] === revision.split(":")[0];
        const groups = user.groups.map(link => link.group.name);
        const {allowed} = evaluateAccess({claims: {groups, active: trusted},
          adminBlocked: user.adminBlocked, allowedGroups});
        await tx.session.deleteMany({where: {userId: id}});
        await tx.user.update({where: {id}, data: {
          policyRevision: revision, enabledByPolicy: allowed,
          ...refreshedRole(allowed ? resolveRole(groups, roles) : "USER", allowed, user.adminBaseRole),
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