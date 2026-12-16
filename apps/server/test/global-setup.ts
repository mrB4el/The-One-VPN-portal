import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://portal:***@127.0.0.1:5432/portal?schema=public";

const require = createRequire(import.meta.url);

/**
 * Vitest global setup: apply Prisma migrations (idempotent) and reset the
 * test database to a clean slate.
 *
 * WARNING: this TRUNCATES every table. It is meant for the throwaway dev
 * database (docker container `vpn-portal-pg-dev`) only — never point
 * DATABASE_URL at a production or shared database when running tests.
 */
export async function setup(): Promise<void> {
  const serverDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  const prismaCli = require.resolve("prisma/build/index.js");

  execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
    cwd: serverDir,
    env: { ...process.env, DATABASE_URL },
    stdio: "pipe",
  });

  const db = new PrismaClient({ datasourceUrl: DATABASE_URL });
  await db.$executeRawUnsafe(
    'TRUNCATE TABLE "AuditEvent", "SyncJob", "VpnDevice", "BackendUser", "UserGroup", "Session", "User", "Group", "Backend" RESTART IDENTITY CASCADE',
  );
  await db.$disconnect();
}