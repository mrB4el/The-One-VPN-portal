import { suspensionKey, suspensionPolicy } from "../providers/panels/suspension.js";
import { createHash } from "node:crypto";
import type { Backend, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { ApiError } from "../errors.js";
import { claim, lockLease, finishJob, MAX_ATTEMPTS, type Result } from "./lease.js";
import type { createPanelRegistry } from "../providers/panels/registry.js";

const payloadSchema = z.object({
  assignmentId: z.number().int().positive(),
  version: z.number().int().nonnegative(),
  binding: z.string().optional(),
});
const observation = z.object({
  disabled: z.boolean(),
  activeSessions: z.number().int().nonnegative(),
  reconnectDenied: z.boolean(),
});
type Panels = ReturnType<typeof createPanelRegistry>;
const retry = (code: string): Result => ({ status: "PENDING", code });

// Bound even non-cooperative transports. The adapter must also honour abort and enforce
// the version and operation key remotely: a timeout cannot recall a transmitted request.
async function bounded<T>(call: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("timeout"));
      }, 10000);
    });
    return await Promise.race([call(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** Process at most one suspension for a configured instance. Never infer VPN state from local policy. */
export async function runSuspension(
  db: PrismaClient,
  backend: Backend,
  panels: Panels,
) {
  const claimed = await claim(db, backend.id, "suspend", "assignment");
  if (!claimed) return "IDLE";
  const job = claimed;
  const { userId, backendId, id, attempts, idempotencyKey } = job;
  const parsed = payloadSchema.safeParse(job.payloadJson);
  const payload = parsed.success ? parsed.data : null;

  // Check, dispatch and finish use separate transactions. No lock spans panel I/O.
  async function checkpoint(result?: Result) {
    return db.$transaction(async (tx) => {
      if (!await lockLease(tx, job)) return { status: "LOST" as const };
      const assignment = await tx.backendUser.findUnique({
        where: { userId_backendId: { userId, backendId } },
        include: { user: true, backend: true },
      });
      const finish = (result: Result) => finishJob(tx, job, result);
      if (
        !payload ||
        idempotencyKey !== suspensionKey(payload.assignmentId, payload.version)
      )
        return finish({ status: "FAILED", code: "INVALID_INTENT" });
      if (
        !assignment ||
        assignment.id !== payload.assignmentId ||
        assignment.version !== payload.version ||
        assignment.desiredStatus !== "disabled" ||
        (!assignment.user.adminBlocked && assignment.user.enabledByPolicy && suspensionPolicy(assignment.backend.kind).scope === "assignment")
      )
        return finish({ status: "SUPERSEDED", code: "STALE_INTENT" });
      const { backend: current, externalResourceId: externalId } = assignment;
      if (attempts > MAX_ATTEMPTS)
        return finish({ status: "FAILED", code: "LEASE_EXHAUSTED" });
      if (!current.enabled) return finish(retry("BACKEND_DISABLED"));
      if (
        !panels.matches(current) ||
        current.kind !== backend.kind ||
        current.baseUrl !== backend.baseUrl ||
        current.credentialsRef !== backend.credentialsRef
      )
        return finish({ status: "FAILED", code: "CONFIG_CHANGED" });
      const policy = suspensionPolicy(current.kind);
      if (policy.scope === "device")
        return finish({ status: "UNSUPPORTED", code: policy.assignmentRefusal });
      if (!externalId?.trim())
        return finish({ status: "FAILED", code: "MISSING_RESOURCE" });
      const other = await tx.backendUser.findFirst({
        where: {
          backendId,
          externalResourceId: externalId,
          id: { not: assignment.id },
        },
        select: { id: true },
      });
      if (other)
        return finish({ status: "FAILED", code: "AMBIGUOUS_RESOURCE" });
      const binding = createHash("sha256")
        .update(
          JSON.stringify([
            userId,
            backendId,
            current.kind,
            current.baseUrl,
            current.credentialsRef,
            externalId,
          ]),
        )
        .digest("hex");
      if (payload.binding !== undefined && payload.binding !== binding)
        return finish({ status: "FAILED", code: "BINDING_CHANGED" });
      if (payload.binding === undefined) {
        await tx.syncJob.update({
          where: { id },
          data: { payloadJson: { ...payload, binding } },
        });
        payload.binding = binding;
      }
      if (!result)
        return {
          status: "READY" as const,
          request: { externalId, idempotencyKey, version: payload.version },
        };
      if (result.status === "DONE")
        await tx.backendUser.update({
          where: { id: assignment.id },
          data: {
            confirmedStatus: "disabled",
            lastSyncedAt: new Date(),
            lastError: null,
          },
        });
      return finish(result);
    });
  }
  const start = await checkpoint();
  if (start.status !== "READY") return start.status;
  const inspect = async () =>
    observation.parse(
      await bounded((signal) =>
        panels.inspectSuspension(backendId, { ...start.request, signal }),
      ),
    );
  function failure(e: unknown): Result {
    if (e instanceof ApiError && e.code === "BACKEND_UNSUPPORTED")
      return { status: "UNSUPPORTED", code: e.code };
    if (e instanceof ApiError && !e.retryable)
      return { status: "FAILED", code: e.code };
    if (e instanceof z.ZodError) return retry("INVALID_OBSERVATION");
    return retry("BACKEND_UNAVAILABLE");
  }
  const verified = (s: z.infer<typeof observation>) =>
    s.disabled && s.reconnectDenied && s.activeSessions === 0;
  let before;
  try {
    before = await inspect();
  } catch (e) {
    return (await checkpoint(failure(e))).status;
  }
  if (verified(before)) return (await checkpoint({ status: "DONE" })).status;
  const ready = await checkpoint();
  if (ready.status !== "READY") return ready.status;
  let result: Result;
  try {
    await bounded((signal) =>
      panels.suspend(backendId, { ...ready.request, signal }),
    );
    result = verified(await inspect())
      ? { status: "DONE" }
      : retry("REVOKE_PENDING");
  } catch (e) {
    result = failure(e);
  }
  return (await checkpoint(result)).status;
}
