import { suspensionKey } from "../providers/panels/suspension.js";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import type { AppDeps } from "../app.js";
import { ApiError } from "../errors.js";
import {
  makeCsrfGuard,
  makeRoleGuard,
  type makeSessionGuard,
} from "../plugins/session-guard.js";
import { recordAudit } from "../services/audit.js";
import { subscriptionAccess } from "../services/subscription-access.js";
import type { PanelModules } from "../providers/panels/modules.js";

const input = z
  .object({
    backendId: z.number().int().positive(),
    title: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[^\x00-\x1f\x7f]+$/),
  })
  .strict();
const missing = () => new ApiError("NOT_FOUND", "Device unavailable", 404);
// DELETE cancels an unclaimed slot. Issued clients require confirmed worker removal.
export function deviceRoutes(
  app: FastifyInstance,
  { db, config }: AppDeps,
  guard: ReturnType<typeof makeSessionGuard>,
  reject: (req: { query: unknown }) => void,
  modules: PanelModules,
  alias?: {kind: string; path: string},
) {
  const path = alias?.path ?? "/api/me/devices";
  const preHandler = [guard, makeRoleGuard(["USER"])];
  const write = {
    preHandler: [...preHandler, makeCsrfGuard()],
    config: { rateLimit: { max: config.rateLimitStrictMax } },
  };
  async function catalog(
    tx: Prisma.TransactionClient,
    userId: number,
    sessionId?: string,
  ) {
    if (sessionId) {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
      if (
        !(await tx.session.count({
          where: { id: sessionId, userId, expiresAt: { gt: new Date() } },
        }))
      )
        throw new ApiError("SESSION_EXPIRED", "Expired", 401);
      await tx.$queryRaw`SELECT b.id FROM "Backend" b
        JOIN "BackendUser" a ON a."backendId" = b.id
        WHERE a."userId" = ${userId} ORDER BY b.id FOR SHARE OF b`;
    }
    const { user, eligible, assignedGroup } = await subscriptionAccess(
      config,
      tx,
      userId,
    );
    const rows = await tx.backendUser.findMany({
      where: {
        userId,
        desiredStatus: "enabled",
        backend: { enabled: true, ...(alias ? {kind: alias.kind} : {}) },
      },
      include: { backend: true },
    });
    return rows.flatMap(({ backend, backendId, id: assignmentId, version }) => {
      const policy = modules.devicePolicy(backend);
      if (!policy || !policy.allows(assignedGroup, !!eligible))
        return [];
      const all = user.devices.filter((d) => d.backendId === backendId);
      const devices = all
        .filter(
          (d) =>
            d.policy.startsWith(policy.slotPrefix) &&
            d.protocol === policy.protocol &&
            d.confirmedStatus === null &&
            d.desiredStatus === "requested" &&
            d.subscriptionCiphertext === null,
        )
        .map(({ id, title }) => ({ id, title }));
      return [
        {
          backendId,
          name: backend.name,
          devices,
          issued: all.filter(d => d.protocol === policy.protocol && d.backendResourceId && (
            (d.policy.startsWith(policy.slotPrefix) && ["issue_failed", "remove"].includes(d.desiredStatus)) ||
            (d.confirmedStatus === "enabled" && policy.ownsIssued(d.id, d.policy))))
            .map(({ id, title, desiredStatus }) => ({ id, title, failed: desiredStatus === "issue_failed",
              pending: !["enabled", "issue_failed"].includes(desiredStatus) })),
          used: all.length,
          limit: policy.limit,
          policy,
          assignmentId,
          version,
          revision: policy.revision,
        },
      ];
    });
  }
  app.get(path, { preHandler }, async (req) => {
    reject(req);
    const panels = await catalog(db, req.user!.id);
    return { panels: panels.map(({ backendId, name, devices, issued, used, limit, assignmentId, version, revision }) =>
      ({ backendId, name, devices, issued, used, limit, assignmentId, version, revision })) };
  });
  app.post(path, write, async (req, reply) => {
    reject(req);
    const data = input.safeParse(req.body);
    if (!data.success)
      throw new ApiError("INVALID_REQUEST", "Invalid device", 400);
    const { backendId, title } = data.data;
    const userId = req.user!.id;
    const result = await db.$transaction(async (tx) => {
      const panel = (await catalog(tx, userId, req.sessionId!)).find(
        (p) => p.backendId === backendId,
      );
      if (!panel) throw missing();
      if (
        panel.used >= panel.limit ||
        [...panel.devices, ...panel.issued].some((d) => d.title.toLowerCase() === title.toLowerCase())
      )
        throw new ApiError("CONFLICT", "Device limit or duplicate", 409);
      const { id } = await tx.vpnDevice.create({
        data: {
          userId,
          backendId,
          title,
          protocol: panel.policy.protocol,
          policy: panel.policy.slotPrefix + randomUUID(),
          desiredStatus: "requested",
        },
      });
      // Issue the client for this device (ADR-0008). The worker creates the
      // client and seals the subscription; readback decides success.
      await tx.syncJob.create({
        data: {
          userId,
          backendId,
          action: "provision",
          idempotencyKey: `provision:${panel.assignmentId}:${panel.version}:${id}`,
          payloadJson: {
            assignmentId: panel.assignmentId,
            version: panel.version,
            revision: panel.revision,
            deviceId: id,
          },
        },
      });
      await recordAudit(tx, {
        actorType: "user",
        actorId: String(userId),
        backendId,
        targetType: "device",
        targetId: String(id),
        action: "device.reserve",
        success: true,
      });
      return { id, title };
    });
    return reply.code(201).send(result);
  });
  for (const operation of ["rotate", "remove"] as const) {
    app.post(`${path}/:id/${operation}`, write, async (req, reply) => {
      reject(req);
      const userId = req.user!.id;
      const { id } = req.params as { id: string };
      await db.$transaction(async (tx) => {
        const panel = (await catalog(tx, userId, req.sessionId!)).find(p =>
          p.issued.some(d => String(d.id) === id && !d.pending && (!d.failed || operation === "remove")));
        if (!panel) throw missing();
        const { assignmentId, version, backendId, revision } = panel;
        const deviceId = Number(id);
        await tx.vpnDevice.update({ where: { id: deviceId, userId, backendId },
          data: { desiredStatus: operation, subscriptionCiphertext: null } });
        await tx.syncJob.create({ data: {
          userId, backendId, action: "suspend",
          idempotencyKey: suspensionKey(assignmentId, version, deviceId),
          payloadJson: { assignmentId, version, revision, deviceId, operation },
        } });
        await recordAudit(tx, { actorType: "user", actorId: String(userId), backendId,
          targetType: "device", targetId: id, action: `device.${operation}`, success: true });
      });
      return reply.code(202).send({ accepted: true });
    });
  }
  app.delete(path + "/:id", write, async (req, reply) => {
    reject(req);
    const userId = req.user!.id;
    const { id } = req.params as { id: string };
    await db.$transaction(async (tx) => {
      const p = (await catalog(tx, userId, req.sessionId!)).find((p) =>
        p.devices.some((d) => String(d.id) === id),
      );
      if (!p) throw missing();
      // Serialize cancellation with claim(). A retry may already have created a
      // remote client even if the first response never reached the worker.
      const intent = {
        userId, backendId: p.backendId, action: "provision",
        payloadJson: { path: ["deviceId"], equals: Number(id) },
      };
      const cancelled = await tx.syncJob.updateMany({
        where: { ...intent, status: "PENDING", attempts: 0 },
        data: { status: "SUPERSEDED", completedAt: new Date() },
      });
      // Slots created before per-device issuance have no job.
      const total = await tx.syncJob.count({ where: intent });
      // A stale first attempt can finish before dispatch. The delete below also
      // requires no resource handle (persisted before any panel mutation).
      if (cancelled.count !== total && !(total === 1 && await tx.syncJob.findFirst({
        where: { ...intent, status: "SUPERSEDED", lastError: "STALE_INTENT",
          attempts: 1, completedAt: { not: null } },
        select: { id: true },
      }))) throw new ApiError("CONFLICT", "Provision already started", 409);
      const removed = await tx.vpnDevice.deleteMany({
        where: {
          id: Number(id),
          userId,
          backendId: p.backendId,
          protocol: p.policy.protocol,
          policy: { startsWith: p.policy.slotPrefix },
          desiredStatus: "requested",
          confirmedStatus: null,
          subscriptionCiphertext: null,
          backendResourceId: null,
        },
      });
      if (removed.count !== 1) throw missing();
      await recordAudit(tx, {
        actorType: "user",
        actorId: String(userId),
        backendId: p.backendId,
        targetType: "device",
        targetId: id,
        action: "device.cancel",
        success: true,
      });
    });
    return reply.code(204).send();
  });
}
