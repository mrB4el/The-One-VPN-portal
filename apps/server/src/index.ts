import { loadDirectories } from "./providers/directory/registry.js";
import { enrollDirectories, startPolling } from "./services/directory-poll.js";
import { expireDirectoryAccess } from "./services/directory-status.js";
import { reconcileDeniedAccess } from "./services/reconcile-access.js";
import { refreshPolicies } from "./services/policy-refresh.js";
import { purgeExpiredSessions } from "./services/session.js";
import { PrismaClient } from "@prisma/client";
import { runtimeConfig, setupAdmin } from "./services/setup.js";
import { createLogger } from "./logger.js";
import { buildApp } from "./app.js";
import { refreshPanels } from "./providers/panels/configuration.js";
import { reportStartupFailure, type StartupStage } from "./startup-error.js";

// Fixed allowlisted stage, advanced as startup progresses; never echoed input.
let startupStage: StartupStage = "config";

async function main(): Promise<void> {
  const db = new PrismaClient();
  const config = await runtimeConfig(db);
  const logger = createLogger(config.logLevel);
  startupStage = "database";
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
  let cursor = 0;
  const repair = async () => {
    const result = await reconcileDeniedAccess(db, cursor);
    cursor = result.after;
    if (result.failed) logger.error({failed:result.failed}, "Access reconciliation incomplete");
  };
  let running: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (running) return;
    running = Promise.allSettled([cleanup(), expireDirectoryAccess(db), refreshPanels(db, config), repair()]).then(results => {
      if (results.some(r => r.status === "rejected")) logger.error("Directory expiry, session cleanup, panel refresh or access reconciliation failed");
    }).finally(() => { running = undefined; });
  }, 60_000).unref();
  startupStage = "listen";
  const app = await buildApp({ config, db, logger, directories });
  await app.listen({ port: config.port, host: config.host });
  logger.info({ port: config.port, host: config.host }, "portal listening");
  startupStage = "runtime";

  const stopPolling = startPolling(db,directories,() => logger.warn("Directory check failed"));
  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, "shutting down");
    clearInterval(timer);
    await Promise.all([app.close(),stopPolling(),running]);
    await db.$disconnect();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((error: unknown) => {
  reportStartupFailure("api", error, startupStage, {
    write: line => console.error(line),
    exit: code => process.exit(code),
  }, process.exitCode);
});
