import fastify, { type FastifyInstance, type FastifyBaseLogger } from "fastify";
import cookiePlugin from "@fastify/cookie";
import type { PrismaClient } from "@prisma/client";
import type { Logger } from "pino";
import type { AppConfig } from "./config.js";
import { ApiError, normalizeHttpError, toErrorBody } from "./errors.js";
import { registerSecurity } from "./plugins/security.js";
import { healthRoutes } from "./routes/health.js";
import { authRoutes } from "./routes/auth.js";
import { meRoutes } from "./routes/me.js";
import { adminRoutes } from "./routes/admin.js";
import type { OidcService } from "./auth/flow.js";

import { createPanelModules, type PanelModule } from "./providers/panels/modules.js";
import { xuiModule } from "./providers/panels/3xui/module.js";
import { xuiRoutes } from "./routes/xui.js";

export interface AppDeps {
  panelModules?: readonly PanelModule[];
  xuiFetch?: typeof fetch;
  directories?: import("./providers/directory/registry.js").Directories;
  config: AppConfig;
  db: PrismaClient;
  logger: Logger;
  /** Single-provider test override; normal deployments construct the registry. */
  oidc?: OidcService;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = fastify({
    loggerInstance: deps.logger as FastifyBaseLogger,
    logController: new fastify.LogController({ disableRequestLogging: true }),
    bodyLimit: deps.config.bodyLimitBytes,
  });

  // Log the route template, never a raw path, query, cookie or exception.
  app.addHook("onResponse", async (req, reply) => {
    req.log.info({ method: req.method, route: req.routeOptions.url ?? "unmatched",
      status: reply.statusCode }, "request completed");
  });
  app.setNotFoundHandler((req, reply) => {
    reply.code(404).send(toErrorBody(new ApiError("NOT_FOUND", "Route not found", 404), req.id));
  });
  await app.register(cookiePlugin);
  await registerSecurity(app, deps.config);
  app.addHook("onRequest", async (_req, reply) => {
    reply.header("cache-control", "private, no-store");
    reply.header("referrer-policy", "no-referrer");
  });

  // Stable machine-readable errors; never leak internals (§17).
  app.setErrorHandler((err, req, reply) => {
    const safe = normalizeHttpError(err);
    reply.code(safe.httpStatus).send(toErrorBody(safe, req.id));
  });

  await healthRoutes(app, deps);
  const modules = createPanelModules([xuiModule(deps), ...(deps.panelModules ?? [])]);
  await authRoutes(app, deps, modules);
  await meRoutes(app, deps);
  const guard = await adminRoutes(app, deps, modules);
  xuiRoutes(app, deps, guard);

  return app;
}
