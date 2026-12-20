import { PrismaClient } from "@prisma/client";
import { loadConfig } from "../config.js";
import { watchManaged } from "../workers/managed-xui.js";
import { runLocalXui } from "../workers/xui.js";

async function main() {
  if (
    process.argv.length !== 3 ||
    !["--local-once", "--watch-managed"].includes(process.argv[2] ?? "")
  )
    throw new Error();
  const config = loadConfig();
  const db = new PrismaClient({ datasourceUrl: config.databaseUrl });
  try {
    if (process.argv[2] === "--watch-managed") {
      const stop = new AbortController();
      process.once("SIGINT", () => stop.abort());
      process.once("SIGTERM", () => stop.abort());
      await watchManaged(db, config, stop.signal, (backendId, status) => {
        if (status !== "IDLE")
          console.log(JSON.stringify({ backendId, status }));
      });
      return;
    }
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
