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
import { resolvePanel } from "../services/xui-policy.js";

const path = "/api/me/xui-devices";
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
// Slots are local intentions only. Never delete or rotate a live credential via this API.
export function deviceRoutes(
  app: FastifyInstance,
  { db, config }: AppDeps,
  guard: ReturnType<typeof makeSessionGuard>,
  reject: (req: { query: unknown }) => void,
) {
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
      await tx.$queryRaw`SELECT id FROM "Backend" WHERE kind='3xui' ORDER BY id FOR SHARE`;
    }
    const { user, assignedGroup } = await subscriptionAccess(
      config,
      tx,
      userId,
    );
    const rows = await tx.backendUser.findMany({
      where: {
        userId,
        desiredStatus: "enabled",
        backend: { enabled: true, kind: "3xui" },
      },
      include: { backend: true },
    });
    return rows.flatMap(({ backend, backendId, id: assignmentId, version }) => {
      const entry = resolvePanel(config, backend);
      if (!entry || !assignedGroup(entry.policy.provider, entry.policy.group))
        return [];
      const all = user.devices.filter((d) => d.backendId === backendId);
      const devices = all
        .filter(
          (d) =>
            d.policy.startsWith("xui-slot:") &&
            d.protocol === "VLESS" &&
            d.confirmedStatus === null &&
            d.backendResourceId === null &&
            d.subscriptionCiphertext === null,
        )
        .map(({ id, title }) => ({ id, title }));
      return [
        {
          backendId,
          name: backend.name,
          devices,
          used: all.length,
          limit: entry.policy.limit,
          assignmentId,
          version,
          revision: entry.policy.revision,
        },
      ];
    });
  }
  app.get(path, { preHandler }, async (req) => {
    reject(req);
    return { panels: await catalog(db, req.user!.id) };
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
        panel.devices.some((d) => d.title.toLowerCase() === title.toLowerCase())
      )
        throw new ApiError("CONFLICT", "Device limit or duplicate", 409);
      const { id } = await tx.vpnDevice.create({
        data: {
          userId,
          backendId,
          title,
          protocol: "VLESS",
          policy: `xui-slot:${randomUUID()}`,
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
  app.delete(path + "/:id", write, async (req, reply) => {
    reject(req);
    const userId = req.user!.id;
    const { id } = req.params as { id: string };
    await db.$transaction(async (tx) => {
      const p = (await catalog(tx, userId, req.sessionId!)).find((p) =>
        p.devices.some((d) => String(d.id) === id),
      );
      if (!p) throw missing();
      const removed = await tx.vpnDevice.deleteMany({
        where: {
          id: Number(id),
          userId,
          backendId: p.backendId,
          protocol: "VLESS",
          policy: { startsWith: "xui-slot:" },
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
