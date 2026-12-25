import type { PanelModules } from "../providers/panels/modules.js";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import type { AppDeps } from "../app.js";
import { ApiError } from "../errors.js";
import {
  makeCsrfGuard,
  type makeSessionGuard,
} from "../plugins/session-guard.js";
import { recordAudit } from "../services/audit.js";
import { subscriptionAccess } from "../services/subscription-access.js";

export function subscriptionRoutes(
  app: FastifyInstance,
  { db, config }: AppDeps,
  guard: ReturnType<typeof makeSessionGuard>,
  reject: (req: { query: unknown }) => void,
  modules: PanelModules,
) {
  async function snapshot(tx: Prisma.TransactionClient, userId: number) {
    const { user, eligible, granted, assignedGroup } = await subscriptionAccess(config, tx, userId);
    const devices = user.devices.filter(d => !modules.reserved(d.backend.kind, d.policy)).map(device => {
      const assignment = user.backendUsers.find(b => b.backendId === device.backendId && b.lastSyncedAt);
      const delivery = granted && assignment && device.desiredStatus === "enabled" && device.confirmedStatus === "enabled"
        ? modules.subscription({userId, device, assignment, assignedGroup, eligible}) : undefined;
      return { id: device.id, title: device.title, protocol: device.protocol, delivery };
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
      devices: devices.map(({ id, title, protocol, delivery }) => ({
        id,
        title,
        protocol,
        available: !!delivery,
        ...(delivery?.kind === "file" ? {format:"file"} : {}),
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
          (d) => String(d.id) === id && d.delivery,
        );
        if (!device?.delivery)
          throw new ApiError("NOT_FOUND", "Subscription unavailable", 404);
        const value = device.delivery.open();
        if (!value || Buffer.byteLength(value) > (device.delivery.kind === "file" ? 65536 : 2048))
          throw new ApiError("BACKEND_UNAVAILABLE", "Invalid subscription", 503);
        await recordAudit(tx, {
          actorType: "user",
          actorId: String(owner),
          action: "subscription.reveal",
          targetType: "device",
          targetId: id,
          success: true,
        });
        return device.delivery.kind === "file" ? {format:"file", content:value} : {url:value};
      });
    },
  );
}
