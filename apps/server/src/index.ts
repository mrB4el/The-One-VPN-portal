import { refreshPolicies } from "./services/policy-refresh.js";
import { purgeExpiredSessions } from "./services/session.js";
import { PrismaClient } from "@prisma/client";
import { loadConfig } from "./config.js";
import { createLogger } from "./logger.js";
import { buildApp } from "./app.js";
import { createOidcService } from "./auth/oidc.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config.logLevel);
  const db = new PrismaClient({ datasourceUrl: config.databaseUrl });
  const oidc = createOidcService(config, logger);

  await refreshPolicies(db, config);
  const cleanup = () => Promise.all([
    purgeExpiredSessions(db), db.authFlow.deleteMany({ where: { expiresAt: { lte: new Date() } } }),
  ]);
  await cleanup();
  const timer = setInterval(() => {
    void cleanup().catch(() => logger.error("Session and flow cleanup failed"));
  }, 60_000).unref();
  const app = await buildApp({ config, db, logger, oidc });
  await app.listen({ port: config.port, host: config.host });
  logger.info({ port: config.port, host: config.host }, "portal listening");

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, "shutting down");
    clearInterval(timer);
    await app.close();
    await db.$disconnect();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch(() => {
  console.error("Portal startup failed; check configuration, migrations and database access");
  process.exit(1);
});
