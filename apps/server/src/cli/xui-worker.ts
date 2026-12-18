import { PrismaClient } from "@prisma/client";
import { loadConfig } from "../config.js";
import { runLocalXui } from "../workers/xui.js";

async function main() {
  if (process.argv.length !== 3 || process.argv[2] !== "--local-once") throw new Error();
  const config = loadConfig();
  const db = new PrismaClient({ datasourceUrl: config.databaseUrl });
  try {
    const status = await runLocalXui(db, config, process.env);
    console.log(JSON.stringify({ status }));
    if (status !== "DONE" && status !== "IDLE") process.exitCode = 2;
  } finally {
    await db.$disconnect();
  }
}

main().catch(() => {
  console.error("XUI_WORKER_FAILED");
  process.exitCode = 1;
});
