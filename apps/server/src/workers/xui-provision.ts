import type { Backend, PrismaClient } from "@prisma/client";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import { ApiError } from "../errors.js";
import { vlessIdentity } from "../providers/panels/xui-identity.js";
import { XuiClient } from "../providers/panels/xui.js";
import { resolvePanel } from "../services/xui-policy.js";
import { subscriptionAccess } from "../services/subscription-access.js";
import { storeVlessSubscription } from "../providers/panels/3xui/subscription.js";
import { claim, lockLease, finishJob, MAX_ATTEMPTS, type Result } from "./lease.js";

import { mode } from "../providers/panels/lucx/adapter.js";
import { policyAllows } from "../services/xui-groups.js";

const plan = z.object({
  assignmentId: z.number().int().positive(),
  version: z.number().int().nonnegative(),
  revision: z.string().uuid(),
  deviceId: z.number().int().positive(),
}).strict();
const retry = (code: string): Result => ({ status: "PENDING", code });

function mapError(e: unknown): Result {
  if (e instanceof ApiError && e.code === "BACKEND_UNSUPPORTED")
    return { status: "UNSUPPORTED", code: e.code };
  if (e instanceof ApiError && !e.retryable)
    return { status: "FAILED", code: e.code };
  return retry("PROVISION_PENDING");
}

// Issue one device's client (ADR-0008: one client per device). Creates the client
// with ensureVless, records the identity, seals the subscription and stores the
// ciphertext. Readback and decrypt validation are the success proofs.
export async function runXuiProvision(
  db: PrismaClient,
  backend: Backend,
  config: AppConfig,
  fetchImpl: typeof fetch = fetch,
) {
  const entry = resolvePanel(config, backend);
  const claimed = await claim(db, backend.id, "provision");
  if (!claimed) return "IDLE";
  const job = claimed;
  const { userId, backendId, id, attempts, idempotencyKey } = job;
  const parsed = plan.safeParse(job.payloadJson);
  const intent = parsed.success ? parsed.data : null;
  const encryptionKey = config.subscriptionKeyHex;

  async function checkpoint(
    result?: Result,
    issued?: { externalResourceId: string },
    sealed?: string,
    beforeCreate = false,
  ) {
    return db.$transaction(async (tx) => {
      if (!(await lockLease(tx, job))) return { status: "LOST" as const };
      const finish = async (r: Result) => {
        const final = await finishJob(tx, job, r);
        const belongs = intent &&
          idempotencyKey === `provision:${intent.assignmentId}:${intent.version}:${intent.deviceId}`;
        const unresolved = final.status === "FAILED" || final.status === "UNSUPPORTED" ||
          (final.status === "SUPERSEDED" && r.code === "STALE_INTENT");
        if (belongs && unresolved) {
          // A lost response or panel revision change can leave a real client.
          // Retain the persisted ownership handle so only verified removal can
          // clean it up. Never revive deleted/moved devices or auto-retry writes.
          await tx.vpnDevice.updateMany({
            where: { id: intent.deviceId, userId, backendId, desiredStatus: "requested",
              backendResourceId: { not: null }, policy: { startsWith: "xui-slot:" } },
            data: { desiredStatus: "issue_failed" },
          });
        }
        return final;
      };
      if (
        !intent ||
        idempotencyKey !== `provision:${intent.assignmentId}:${intent.version}:${intent.deviceId}`
      )
        return finish({ status: "FAILED", code: "INVALID_INTENT" });
      const assignment = await tx.backendUser.findUnique({
        where: { userId_backendId: { userId, backendId } },
        include: { backend: true },
      });
      const resolved = assignment && resolvePanel(config, assignment.backend);
      const { user, eligible, assignedGroup } = await subscriptionAccess(config, tx, userId);
      const device = await tx.vpnDevice.findUnique({ where: { id: intent.deviceId } });
      const valid =
        // assignedGroup enforces current policy for both first issue and active users.
        assignment && resolved && user.role === "USER" && device &&
        ["requested", "enabled"].includes(device.desiredStatus) &&
        assignment.id === intent.assignmentId &&
        assignment.version === intent.version &&
        assignment.desiredStatus === "enabled" &&
        assignment.backendId === backend.id &&
        resolved.policy.revision === intent.revision &&
        device.userId === userId &&
        device.backendId === backendId &&
        device.protocol === (resolved.policy.protocol ?? "VLESS") &&
        policyAllows(resolved.policy, assignedGroup, !!eligible);
      if (!valid)
        return finish({ status: "SUPERSEDED", code: "STALE_INTENT" });
      if (!resolved.target.subBase && (resolved.policy.protocol ?? "VLESS") !== "CSQTT")
        return finish({ status: "FAILED", code: "XUI_SUB_CONFIG" });
      if (attempts > MAX_ATTEMPTS)
        return finish({ status: "FAILED", code: "LEASE_EXHAUSTED" });
      if (!assignment.backend.enabled)
        return finish(retry("BACKEND_DISABLED"));
      if (sealed !== undefined) {
        // lockLease holds the user row. A failed store rolls back activation too.
        if (user.status === "PROVISIONING") {
          await tx.user.update({ where: { id: userId }, data: { status: "ACTIVE" } });
        }
        await storeVlessSubscription(
          tx,
          { userId, backendId, deviceId: device.id, assignmentId: assignment.id, version: assignment.version, externalResourceId: device.backendResourceId! },
          sealed,
          encryptionKey!, resolved.policy.protocol,
        );
        return finish({ status: "DONE" });
      }
      if (issued) {
        await tx.vpnDevice.update({
          where: { id: device.id },
          data: {
            backendResourceId: issued.externalResourceId,
            // Issued devices leave the slot catalog but must remain distinct
            // under the user/backend/protocol/policy unique constraint.
            policy: `xui-device:${device.id}`,
            desiredStatus: "enabled",
            confirmedStatus: "enabled",
          },
        });
        await tx.backendUser.update({
          where: { id: assignment.id },
          data: { confirmedStatus: "enabled", lastSyncedAt: new Date(), lastError: null },
        });
        return { status: "SEAL" as const };
      }
      if (result) return finish(result);
      if (!entry || entry.policy.revision !== intent.revision ||
          !["requested", "enabled"].includes(device.desiredStatus))
        return finish({ status: "SUPERSEDED", code: "STALE_INTENT" });
      // Persist the deterministic revocation handle before any remote write.
      // This is not issuance: no confirmed state or ciphertext is granted here.
      const { email } = vlessIdentity({ panelGuid: entry.target.guid,
        deviceId: device.id, inboundId: entry.policy.inboundId }, entry.target.key);
      if (device.backendResourceId && device.backendResourceId !== email)
        return finish({ status: "FAILED", code: "BINDING_CHANGED" });
      if (!device.backendResourceId)
        await tx.vpnDevice.update({ where: { id: device.id }, data: { backendResourceId: email } });
      if (beforeCreate) {
        // Preflight reads can exhaust the lease. Never revive an expired attempt.
        const renewed = await tx.$executeRaw`UPDATE "SyncJob" SET "startedAt"=clock_timestamp()
          WHERE id=${id} AND status='RUNNING' AND attempts=${attempts}
            AND "startedAt">clock_timestamp()-interval '60 seconds'`;
        if (renewed !== 1) return { status: "LOST" as const };
      }
      return { status: "READY" as const };
    });
  }

  const start = await checkpoint();
  if (start.status !== "READY") return start.status;
  if (!entry || !intent || !encryptionKey) return "WORKER_ERROR";
  const client = new XuiClient(entry.target.base, entry.target.token, fetchImpl, mode(entry.policy,entry.target));
  const target = {
    panelGuid: entry.target.guid,
    deviceId: intent.deviceId,
    inboundId: entry.policy.inboundId,
  };
  const key = entry.target.key;

  class DispatchStopped extends Error {
    constructor(readonly status: Exclude<Awaited<ReturnType<typeof checkpoint>>["status"], "READY">) {
      super("Dispatch stopped");
    }
  }
  let issued: { externalResourceId: string };
  try {
    issued = await client.ensureVless(target, key, async () => {
      const current = await checkpoint(undefined, undefined, undefined, true);
      if (current.status !== "READY") throw new DispatchStopped(current.status);
    });
  } catch (e) {
    if (e instanceof DispatchStopped) return e.status;
    return (await checkpoint(mapError(e))).status;
  }
  const phase2 = await checkpoint(undefined, issued);
  if (phase2.status !== "SEAL") return phase2.status;

  let sealed: string;
  try {
    sealed = await client.sealSubscription(target, key, {
      base: entry.target.subBase, encryptionKey: encryptionKey!,
      userId, backendId, deviceId: intent.deviceId, assignmentId: intent.assignmentId,
      version: intent.version, externalResourceId: issued.externalResourceId,
    }, fetchImpl);
  } catch (e) {
    return (await checkpoint(mapError(e))).status;
  }
  return (await checkpoint(undefined, undefined, sealed)).status;
}