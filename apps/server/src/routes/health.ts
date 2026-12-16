import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../app.js";

export async function healthRoutes(
  app: FastifyInstance,
  deps: AppDeps,
): Promise<void> {
  app.get("/healthz", async (req, reply) => {
    try {
      await deps.db.$queryRaw`SELECT 1`;
      return { status: "ok", uptimeSeconds: Math.round(process.uptime()) };
    } catch {
      reply.code(503);
      return {
        status: "degraded",
        error: {
          code: "INTERNAL",
          message: "Database unavailable",
          retryable: true,
          requestId: req.id,
        },
      };
    }
  });
}