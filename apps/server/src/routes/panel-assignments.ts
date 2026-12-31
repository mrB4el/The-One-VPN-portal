import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppDeps } from "../app.js";
import { ApiError } from "../errors.js";
import {
  makeCsrfGuard,
  makeRoleGuard,
  type makeSessionGuard,
} from "../plugins/session-guard.js";
import type { PanelModules } from "../providers/panels/modules.js";

export function assignmentRoutes(
  app: FastifyInstance,
  { db, config }: Pick<AppDeps, "db" | "config">,
  guard: ReturnType<typeof makeSessionGuard>,
  modules: Pick<PanelModules, "assignmentOptions" | "requestAssignment">,
  assignmentPath = "/api/admin/panels/assignments/:userId",
) {
  const invalid = () => new ApiError("INVALID_REQUEST", "Invalid assignment", 400);
  const conflict = () => new ApiError("CONFLICT", "Panel changed or already assigned", 409);
  const preHandler = [guard, makeRoleGuard(["ADMIN"])];
  const write = {
    preHandler: [...preHandler, makeCsrfGuard()],
    config: { rateLimit: { max: config.rateLimitStrictMax } },
  };
  const positiveId = z.number().int().positive().max(2147483647);
  function targetId(params: unknown) {
    const parsed = z.object({ userId: z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(positiveId) }).safeParse(params);
    if (!parsed.success) throw invalid();
    return parsed.data.userId;
  }
  app.get(assignmentPath, { preHandler }, async (req) => {
    const userId = targetId(req.params);
    return db.$transaction(async tx => {
      if (!await tx.user.findUnique({ where: { id: userId }, select: { id: true } }))
        throw new ApiError("USER_NOT_FOUND", "User not found", 404);
      return { panels: await modules.assignmentOptions(tx, userId) };
    });
  });
  app.post(assignmentPath, write, async (req) => {
    const userId = targetId(req.params);
    const parsed = z.object({ backendId: positiveId, revision: z.string().uuid(), restoreVersion: positiveId.optional() }).strict().safeParse(req.body);
    if (!parsed.success) throw invalid();
    const created = await db.$transaction(tx =>
      modules.requestAssignment(tx, userId, req.user!.id, parsed.data),
    );
    if (!created) throw conflict();
    // No client is issued here: a device reservation enqueues the provision.
    return { userId, backendId: parsed.data.backendId, jobsEnqueued: 0 };
  });
}
