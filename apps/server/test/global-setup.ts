import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

import { testDatabaseUrl } from "./database.js";

const DATABASE_URL = testDatabaseUrl(process.env);

const require = createRequire(import.meta.url);

// Only run against the disposable test database validated above.
export async function setup(): Promise<void> {
  const serverDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  const prismaCli = require.resolve("prisma/build/index.js");

  execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
    cwd: serverDir,
    env: { ...process.env, DATABASE_URL },
    stdio: "pipe",
  });

  const db = new PrismaClient({ datasourceUrl: DATABASE_URL });
  try {
    await db.$executeRawUnsafe(
      'TRUNCATE TABLE "ExternalIdentity", "AuthFlow", "ResyncReceipt", "AuditEvent", "SyncJob", "VpnDevice", "BackendUser", "UserGroup", "Session", "User", "Group", "Backend" RESTART IDENTITY CASCADE',
    );
  } finally {
    await db.$disconnect();
  }
}