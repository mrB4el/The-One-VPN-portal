import { createDecipheriv } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import type { AppDeps } from "../app.js";
import { ApiError } from "../errors.js";
import {
  makeCsrfGuard,
  type makeSessionGuard,
} from "../plugins/session-guard.js";
import {
  directoryFields,
  directoryVeto,
} from "../services/directory-status.js";
import { recordAudit } from "../services/audit.js";
import { parseCsvList, providers } from "../config.js";
import { policyRevision } from "../services/policy.js";

// v1 only. Never reinterpret legacy ciphertext as a URL or contact a panel here.
function decrypt(key: string, value: string, aad: string): string {
  try {
    if (
      value.length > 4096 ||
      !/^v1\.[\w-]{16}\.[\w-]+\.[\w-]{22}$/.test(value)
    )
      throw new Error();
    const [, iv, data, tag] = value.split(".");
    const cipher = createDecipheriv(
      "aes-256-gcm",
      Buffer.from(key, "hex"),
      Buffer.from(iv!, "base64url"),
      { authTagLength: 16 },
    );
    cipher.setAAD(Buffer.from(aad));
    cipher.setAuthTag(Buffer.from(tag!, "base64url"));
    const raw = Buffer.concat([
      cipher.update(Buffer.from(data!, "base64url")),
      cipher.final(),
    ]);
    const url = raw.toString("utf8");
    if (raw.length > 2048 || !/^https:\/\/[^\s]+$/.test(url)) throw new Error();
    const parsed = new URL(url);
    if (parsed.username || parsed.password) throw new Error();
    return url;
  } catch {
    throw new ApiError("BACKEND_UNAVAILABLE", "Subscription unavailable", 503);
  }
}

export function subscriptionRoutes(
  app: FastifyInstance,
  { db, config }: AppDeps,
  guard: ReturnType<typeof makeSessionGuard>,
  reject: (req: { query: unknown }) => void,
) {
  const key = config.subscriptionKeyHex;
  async function snapshot(tx: Prisma.TransactionClient, userId: number) {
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
          select: { backendId: true, lastSyncedAt: true },
        },
        devices: {
          select: {
            id: true,
            title: true,
            protocol: true,
            backendId: true,
            desiredStatus: true,
            confirmedStatus: true,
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
    const devices = user.devices.map((d) => ({
      ...d,
      available: !!(
        key &&
        granted &&
        d.protocol.toUpperCase() === "CSQTT" &&
        d.desiredStatus === "enabled" &&
        d.confirmedStatus === "enabled" &&
        d.subscriptionCiphertext?.startsWith("v1.") &&
        user.backendUsers.some(
          (b) => b.backendId === d.backendId && b.lastSyncedAt,
        )
      ),
    }));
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
        if (!device || !key)
          throw new ApiError("NOT_FOUND", "Subscription unavailable", 404);
        const url = decrypt(
          key,
          device.subscriptionCiphertext!,
          `vpn:v1:${owner}:${device.backendId}:${id}`,
        );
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
