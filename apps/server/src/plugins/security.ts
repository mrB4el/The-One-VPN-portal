import helmet from "@fastify/helmet";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance } from "fastify";
import type { AppConfig } from "../config.js";
import { parseCsvList } from "../config.js";

/**
 * Security baseline (§20): CSP, frame-ancestors none, strict CORS
 * (frontend origin only), global rate limiting. Auth/admin routes get
 * stricter per-route limits via route config.
 */
export async function registerSecurity(
  app: FastifyInstance,
  cfg: AppConfig,
): Promise<void> {
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'none'"],
      },
    },
  });

  await app.register(cors, {
    origin: parseCsvList(cfg.corsOrigin),
    credentials: true,
  });

  await app.register(rateLimit, {
    max: cfg.rateLimitGlobalMax,
    timeWindow: "1 minute",
  });
}