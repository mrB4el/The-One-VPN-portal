import { loadDirectories } from "./providers/directory/registry.js";
import { enrollDirectories, startPolling } from "./services/directory-poll.js";
import { expireDirectoryAccess } from "./services/directory-status.js";
import { refreshPolicies } from "./services/policy-refresh.js";
import { purgeExpiredSessions } from "./services/session.js";
import { PrismaClient } from "@prisma/client";
import { runtimeConfig, setupAdmin } from "./services/setup.js";
import { createLogger } from "./logger.js";
import { buildApp } from "./app.js";
import { refreshPanels } from "./providers/panels/configuration.js";


async function main(): Promise<void> {
  const db = new PrismaClient();
  const config = await runtimeConfig(db);
  const logger = createLogger(config.logLevel);
  if (!await setupAdmin(db, process.env.BOOTSTRAP_ADMIN_PASSWORD))
    logger.warn("Local admin locked: set BOOTSTRAP_ADMIN_PASSWORD (16–256 characters) to initialize");
  delete process.env.BOOTSTRAP_ADMIN_PASSWORD;


  const directories = loadDirectories(config);
  await enrollDirectories(db,directories);
  await refreshPolicies(db, config);
  const cleanup = () => Promise.all([
    purgeExpiredSessions(db), db.authFlow.deleteMany({ where: { expiresAt: { lte: new Date() } } }),
  ]);
  await cleanup();
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void Promise.allSettled([cleanup(), expireDirectoryAccess(db), refreshPanels(db, config)]).then(results => {
      running = false;
      if (results.some(r => r.status === "rejected")) logger.error("Directory expiry, session cleanup or panel refresh failed");
    });
  }, 60_000).unref();
  const app = await buildApp({ config, db, logger, directories });
  await app.listen({ port: config.port, host: config.host });
  logger.info({ port: config.port, host: config.host }, "portal listening");

  const stopPolling = startPolling(db,directories,() => logger.warn("Directory check failed"));
  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, "shutting down");
    clearInterval(timer);
    await Promise.all([app.close(),stopPolling()]);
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
