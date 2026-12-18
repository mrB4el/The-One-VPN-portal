import type { Prisma } from "@prisma/client";
import type { AppConfig } from "../config.js";
import {
  directoryFields,
  directoryVeto,
} from "./directory-status.js";
import { parseCsvList, providers } from "../config.js";
import { policyRevision } from "./policy.js";

export async function subscriptionAccess(config: AppConfig, tx: Prisma.TransactionClient, userId: number) {
  const user = await tx.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      issuer: true,
      status: true,
      enabledByPolicy: true,
      adminBlocked: true,
      policyRevision: true,
      identities: { select: directoryFields },
      groups: {
        select: { group: { select: { providerId: true, name: true } } },
      },
      backendUsers: {
        where: {
          backend: { enabled: true },
          desiredStatus: "enabled",
          confirmedStatus: "enabled",
          lastError: null,
        },
        select: {
          id: true, backendId: true, lastSyncedAt: true, version: true,
          externalResourceId: true, backend: { select: { kind: true } },
        },
      },
      devices: {
        select: {
          id: true,
          title: true,
          protocol: true,
          backendId: true,
          desiredStatus: true,
          confirmedStatus: true,
          backendResourceId: true,
          subscriptionCiphertext: true,
        },
      },
    },
  });
  const primary = providers(config).find(
    (p) => !p.linkOnly && p.oidcIssuerUrl === user.issuer,
  );
  const granted =
    primary &&
    user.policyRevision === policyRevision(primary) &&
    user.status === "ACTIVE" &&
    user.enabledByPolicy &&
    !user.adminBlocked &&
    !directoryVeto(user.identities) &&
    user.groups.some(
      ({ group: g }) =>
        g.providerId === user.issuer &&
        parseCsvList(primary.vpnAllowedGroups).includes(g.name),
    );
  return { user, granted };
}
