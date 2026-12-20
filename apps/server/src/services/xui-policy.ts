import { z } from "zod";
import type { Backend } from "@prisma/client";
import { XuiClient } from "../providers/panels/xui.js";
import type { AppConfig } from "../config.js";

const profile = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
    guid: z.string().uuid(),
    base: z.string().max(512),
    subBase: z.string().max(1800),
  })
  .strict();
export type Profile = z.infer<typeof profile> & { token: string; key: string };
export function loadProfiles(
  env: NodeJS.ProcessEnv,
  encryptionKey?: string,
): Profile[] {
  try {
    const rows = z
      .array(profile)
      .max(64)
      .parse(JSON.parse(env.XUI_PROFILES ?? "[]"));
    const unique = new Set<string>();
    return rows.map((p) => {
      const token = env[`XUI_${p.id.toUpperCase()}_TOKEN`] ?? "";
      const key = env[`XUI_${p.id.toUpperCase()}_KEY`] ?? "";
      const sub = new URL(p.subBase);
      if (
        !encryptionKey ||
        !/^[a-f0-9]{64}$/.test(key) ||
        key === encryptionKey.toLowerCase() ||
        sub.protocol !== "https:" ||
        sub.username ||
        sub.password ||
        sub.href !== p.subBase ||
        /[?#]/.test(p.subBase) ||
        !/^\/[A-Za-z0-9_/-]*\/$/.test(sub.pathname)
      )
        throw Error();
      new XuiClient(p.base, token);
      for (const id of [
        p.id,
        p.guid.toLowerCase(),
        new URL(p.base).href.replace(/\/+$/, ""),
      ]) {
        if (unique.has(id)) throw Error();
        unique.add(id);
      }
      return { ...p, token, key };
    });
  } catch {
    throw new Error("Invalid XUI_PROFILES or credentials");
  }
}
export const settings = z.object({
  profile: profile.shape.id,
  inboundId: z.number().int().positive(),
  provider: z.string().min(1),
  group: z.string().min(1).max(256),
  limit: z.number().int().min(1).max(20),
});
export const managed = settings
  .extend({ guid: z.string().uuid(), revision: z.string().uuid() })
  .strict();
export function resolvePanel(config: AppConfig, b: Backend) {
  const result = managed.safeParse(b.capabilitiesJson);
  if (!result.success || b.kind !== "3xui") return;
  const policy = result.data;
  const target = config.xuiProfiles?.find(
    (p) =>
      p.id === policy.profile &&
      p.guid === policy.guid &&
      p.base === b.baseUrl &&
      b.credentialsRef === `xui:${p.id}`,
  );
  if (target) return { policy, target };
}

import type { Prisma } from "@prisma/client";
import { subscriptionAccess } from "./subscription-access.js";
import { recordAudit } from "./audit.js";

// A profile disappearing, or a more specific group disappearing, must deny cached links too.
export function canReadPanel(
  config: AppConfig,
  b: Backend,
  allowed: (provider: string, group: string) => boolean,
) {
  if (!b.credentialsRef.startsWith("xui:")) return true;
  const entry = resolvePanel(config, b);
  return !!entry && allowed(entry.policy.provider, entry.policy.group);
}

// Called only inside the primary login transaction with the owner locked.
export async function planXui(
  tx: Prisma.TransactionClient,
  config: AppConfig,
  userId: number,
) {
  if (!config.xuiProfiles?.length) return;
  const { user, assignedGroup } = await subscriptionAccess(config, tx, userId);
  if (user.role !== "USER") return;
  const panels = await tx.$queryRaw<
    Backend[]
  >`SELECT * FROM "Backend" WHERE kind='3xui' AND enabled AND "credentialsRef" LIKE 'xui:%' ORDER BY id FOR SHARE`;
  for (const backend of panels) {
    const entry = resolvePanel(config, backend);
    if (!entry) continue;
    const { provider, group, revision } = entry.policy;
    const backendId = backend.id;
    const existing = await tx.backendUser.findUnique({
      where: { userId_backendId: { userId, backendId } },
    });
    if (!assignedGroup(provider, group)) {
      if (existing?.desiredStatus === "enabled") {
        const row = await tx.backendUser.update({
          where: { id: existing.id },
          data: { desiredStatus: "disabled", version: { increment: 1 } },
        });
        await tx.syncJob.create({
          data: {
            userId,
            backendId,
            action: "suspend",
            idempotencyKey: `suspend:${row.id}:${row.version}`,
            payloadJson: { assignmentId: row.id, version: row.version },
          },
        });
      }
      continue;
    }
    if (existing) continue; // Neither resume nor replace a previously disabled assignment.
    const row = await tx.backendUser.create({
      data: { userId, backendId, desiredStatus: "enabled" },
    });
    await tx.syncJob.create({
      data: {
        userId,
        backendId,
        action: "provision",
        idempotencyKey: `provision:${row.id}:${row.version}`,
        payloadJson: { assignmentId: row.id, version: row.version, revision },
      },
    });
    await recordAudit(tx, {
      actorType: "system",
      action: "xui.assignment.requested",
      targetType: "user",
      targetId: String(userId),
      backendId,
      success: true,
    });
  }
}
