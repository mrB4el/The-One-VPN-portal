import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppDeps } from "../app.js";
import { ApiError } from "../errors.js";
import { makeCsrfGuard, makeRoleGuard, type makeSessionGuard } from "../plugins/session-guard.js";
import { recordAudit } from "../services/audit.js";

export function securityRoutes(app: FastifyInstance, { config, db }: AppDeps, guard: ReturnType<typeof makeSessionGuard>) {
  const path = "/api/admin/security";
  const preHandler = [guard, makeRoleGuard(["ADMIN"])];
  const serverSeconds = config.sessionTtlSeconds;
  const command = z.object({
    revision: z.number().int().min(0).max(2147483646),
    limitSeconds: z.number().int().min(900).max(Math.min(serverSeconds, 2147483647)).nullable(),
  }).strict();
  app.get(path, { preHandler }, async () => {
    const { revision, limitSeconds } = await db.sessionPolicy.findUniqueOrThrow({ where: { id: 1 } });
    return { revision, limitSeconds, serverSeconds, effectiveSeconds: Math.min(serverSeconds, limitSeconds ?? serverSeconds) };
  });
  app.post(path, { preHandler: [...preHandler, makeCsrfGuard()],
    config: { rateLimit: { max: config.rateLimitStrictMax } } }, async req => {
    const input = command.safeParse(req.body).data;
    if (!input) throw new ApiError("INVALID_REQUEST", "Invalid session policy", 400);
    const actor = req.user!.id;
    const { revision, limitSeconds } = input;
    return db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${actor} FOR UPDATE`;
      const active = await tx.session.count({ where: { id: req.sessionId!, userId: actor,
        expiresAt: { gt: new Date() }, user: { role: "ADMIN", enabledByPolicy: true, adminBlocked: false } } });
      if (!active) throw new ApiError("FORBIDDEN", "Session changed", 403);
      const result = await tx.sessionPolicy.updateMany({ where: { id: 1, revision },
        data: { revision: { increment: 1 }, limitSeconds } });
      if (!result.count) throw new ApiError("CONFLICT", "Session policy changed", 409);
      await recordAudit(tx, { actorType: "admin", actorId: String(actor), action: "security.update",
        success: true, metadata: { revision: revision + 1, limitSeconds } });
      return { revision: revision + 1, limitSeconds };
    });
  });
}
