import { readFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../app.js";

// Resolved once at startup; the build version is static for the process lifetime.
// Read from the adjacent package.json at runtime so it always matches the deployed
// image without a separate build-time constant to keep in sync.
function readVersion(): string {
  try {
    const pkg = JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
    ) as { version?: unknown };
    return typeof pkg.version === "string" ? pkg.version : "unknown";
  } catch {
    return "unknown";
  }
}
const version = readVersion();

export async function healthRoutes(
  app: FastifyInstance,
  deps: AppDeps,
): Promise<void> {
  app.get("/healthz", async (req, reply) => {
    try {
      await deps.db.$queryRaw`SELECT 1`;
      return { status: "ok", version, uptimeSeconds: Math.round(process.uptime()) };
    } catch {
      reply.code(503);
      return {
        status: "degraded",
        version,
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
