import { decryptSubscription, vlessAad } from "../services/subscription.js";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import type { AppDeps } from "../app.js";
import { ApiError } from "../errors.js";
import {
  makeCsrfGuard,
  type makeSessionGuard,
} from "../plugins/session-guard.js";
import { recordAudit } from "../services/audit.js";
import { canReadPanel } from "../services/xui-policy.js";
import { subscriptionAccess } from "../services/subscription-access.js";

export function subscriptionRoutes(
  app: FastifyInstance,
  { db, config }: AppDeps,
  guard: ReturnType<typeof makeSessionGuard>,
  reject: (req: { query: unknown }) => void,
) {
  const key = config.subscriptionKeyHex;
  async function snapshot(tx: Prisma.TransactionClient, userId: number) {
    const { user, granted, assignedGroup } = await subscriptionAccess(config, tx, userId);
    const devices = user.devices.filter(d=>!d.policy.startsWith("xui-slot:")).map((d) => {
      const assignment = user.backendUsers.find(b => b.backendId === d.backendId && b.lastSyncedAt && canReadPanel(config,b.backend,assignedGroup));
      let aad: string | undefined;
      if (key && granted && assignment && d.desiredStatus === "enabled" && d.confirmedStatus === "enabled") {
        if (d.protocol.toUpperCase() === "CSQTT" && d.subscriptionCiphertext?.startsWith("v1.")) {
          aad = `vpn:v1:${userId}:${d.backendId}:${d.id}`;
        } else if (d.protocol === "VLESS" && assignment.backend.kind === "3xui" &&
            d.subscriptionCiphertext?.startsWith("v2.") && d.backendResourceId &&
            assignment.externalResourceId === d.backendResourceId) {
          aad = vlessAad({ userId, backendId: d.backendId, deviceId: d.id,
            assignmentId: assignment.id, version: assignment.version, externalResourceId: d.backendResourceId });
        }
      }
      return { ...d, aad, available: aad !== undefined };
    });
    const lastSyncedAt = user.backendUsers.reduce<Date | null>(
      (last, b) =>
        b.lastSyncedAt && (!last || b.lastSyncedAt > last)
          ? b.lastSyncedAt
          : last,
      null,
    );
    return { devices, lastSyncedAt };
  }
  app.get("/api/me/subscriptions", { preHandler: guard }, async (req) => {
    reject(req);
    const { devices, lastSyncedAt } = await snapshot(db, req.user!.id);
    return {
      lastSyncedAt,
      devices: devices.map(({ id, title, protocol, available }) => ({
        id,
        title,
        protocol,
        available,
      })),
    };
  });
  app.post(
    "/api/me/subscriptions/:id/reveal",
    {
      preHandler: [guard, makeCsrfGuard()],
      config: { rateLimit: { max: config.rateLimitStrictMax } },
    },
    async (req) => {
      reject(req);
      if (req.body != null)
        throw new ApiError("INVALID_REQUEST", "Body not accepted", 400);
      const owner = req.user!.id;
      const { id } = req.params as { id: string };
      return db.$transaction(async (tx) => {
        // Same lock order as logout. Recheck the session after any competing block.
        await tx.$queryRaw`SELECT id FROM "User" WHERE id=${owner} FOR UPDATE`;
        if (
          !(await tx.session.count({
            where: {
              id: req.sessionId!,
              userId: owner,
              expiresAt: { gt: new Date() },
            },
          }))
        )
          throw new ApiError("SESSION_EXPIRED", "Session expired", 401);
        const device = (await snapshot(tx, owner)).devices.find(
          (d) => String(d.id) === id && d.available,
        );
        if (!device?.aad || !key)
          throw new ApiError("NOT_FOUND", "Subscription unavailable", 404);
        const url = decryptSubscription(key, device.subscriptionCiphertext!, device.aad);
        await recordAudit(tx, {
          actorType: "user",
          actorId: String(owner),
          action: "subscription.reveal",
          targetType: "device",
          targetId: id,
          success: true,
        });
        return { url };
      });
    },
  );
}