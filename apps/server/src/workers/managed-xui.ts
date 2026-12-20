import { setTimeout as delay } from "node:timers/promises";
import type { PrismaClient, Backend } from "@prisma/client";
import type { AppConfig } from "../config.js";
import { z } from "zod";
import { resolvePanel } from "../services/xui-policy.js";
import { subscriptionAccess } from "../services/subscription-access.js";
import { createPanelRegistry } from "../providers/panels/registry.js";
import { XuiClient } from "../providers/panels/xui.js";
import { claim, lockLease, finishJob } from "./lease.js";
import { runSuspension } from "./suspension.js";
import { runXuiRefresh } from "./xui.js";

const plan = z
  .object({
    assignmentId: z.number().int().positive(),
    version: z.number().int().nonnegative(),
    revision: z.string().uuid(),
  })
  .strict();
async function checkProvision(db: PrismaClient, config: AppConfig, b: Backend) {
  const job = await claim(db, b.id, "provision");
  if (!job) return "IDLE";
  return db.$transaction(async (tx) => {
    if (!(await lockLease(tx, job))) return "LOST";
    const intent = plan.safeParse(job.payloadJson).data;
    if (
      !intent ||
      job.idempotencyKey !==
        `provision:${intent.assignmentId}:${intent.version}`
    )
      return (
        await finishJob(tx, job, { status: "FAILED", code: "INVALID_INTENT" })
      ).status;
    const row = await tx.backendUser.findUnique({
      where: { id: intent.assignmentId },
      include: { backend: true },
    });
    const entry = row && resolvePanel(config, row.backend);
    const { assignedGroup } = await subscriptionAccess(config, tx, job.userId);
    if (
      !row ||
      !entry ||
      !row.backend.enabled ||
      row.backendId !== b.id ||
      row.userId !== job.userId ||
      row.version !== intent.version ||
      row.desiredStatus !== "enabled" ||
      entry.policy.revision !== intent.revision ||
      !assignedGroup(entry.policy.provider, entry.policy.group)
    )
      return (
        await finishJob(tx, job, { status: "SUPERSEDED", code: "STALE_INTENT" })
      ).status;
    // Strict is a release gate, not a database capability or an administrator preference.
    return (
      await finishJob(tx, job, {
        status: "UNSUPPORTED",
        code: "XUI_REVOCATION_UNVERIFIED",
      })
    ).status;
  });
}
export async function runManagedOnce(
  db: PrismaClient,
  config: AppConfig,
  backendId: number,
) {
  const b = await db.backend.findUniqueOrThrow({ where: { id: backendId } });
  const entry = resolvePanel(config, b);
  const encryptionKey = config.subscriptionKeyHex;
  if (!entry || !b.enabled || !encryptionKey) throw Error("XUI_CONFIG");
  const suspension = await runSuspension(
    db,
    b,
    createPanelRegistry([b], new Map([["3xui", () => ({})]])),
  );
  if (suspension !== "IDLE") return suspension;
  const result = await checkProvision(db, config, b);
  if (result !== "IDLE") return result;
  const { target, policy } = entry;
  const client = new XuiClient(target.base, target.token);
  return runXuiRefresh(db, b, config, ({ assignmentId, ...binding }) =>
    client.sealSubscription(
      { assignmentId, panelGuid: target.guid, inboundId: policy.inboundId },
      target.key,
      { ...binding, base: target.subBase, encryptionKey },
    ),
  );
}

// Opt-in process, not an API timer. Drain the current lease on SIGTERM, then stop.
export async function watchManaged(
  db: PrismaClient,
  config: AppConfig,
  signal: AbortSignal,
  report: (id: number, status: string) => void,
) {
  const refs = config.xuiProfiles?.map((p) => `xui:${p.id}`);
  if (!refs?.length) throw Error("XUI_CONFIG");
  while (!signal.aborted) {
    const rows = await db.backend.findMany({
      where: { kind: "3xui", enabled: true, credentialsRef: { in: refs } },
      select: { id: true },
      orderBy: { id: "asc" },
    });
    for (const { id } of rows) {
      if (signal.aborted) return;
      const status = await runManagedOnce(db, config, id).catch(
        () => "WORKER_ERROR",
      );
      report(id, status);
    }
    if (!signal.aborted)
      await delay(2000, undefined, { signal }).catch((error) => {
        if (!signal.aborted) throw error;
      });
  }
}
