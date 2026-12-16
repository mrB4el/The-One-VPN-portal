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

  const app = await buildApp({ config, db, logger, oidc });
  await app.listen({ port: config.port, host: config.host });
  logger.info({ port: config.port, host: config.host }, "portal listening");

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, "shutting down");
    await app.close();
    await db.$disconnect();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("Fatal:", err instanceof Error ? err.message : err);
  process.exit(1);
});