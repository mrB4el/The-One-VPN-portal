import { PrismaClient } from "@prisma/client";
import { runtimeConfig } from "../services/setup.js";
import { watchManaged } from "../workers/managed-xui.js";
import { runLocalXui } from "../workers/xui.js";

async function main() {
  if (
    process.argv.length !== 3 ||
    !["--local-once", "--watch-managed"].includes(process.argv[2] ?? "")
  )
    throw new Error();
  const db = new PrismaClient();
  const config = await runtimeConfig(db);
  try {
    if (process.argv[2] === "--watch-managed") {
      const stop = new AbortController();
      process.once("SIGINT", () => stop.abort());
      process.once("SIGTERM", () => stop.abort());
      if (!config.xuiProfiles?.length && !config.xuiTargets?.length) {
        console.log("Worker idle: no XUI_PROFILES configured");
        const { setTimeout } = await import("node:timers/promises");
        while (!stop.signal.aborted) await setTimeout(60000, undefined, { signal: stop.signal }).catch(e => {
          if (!stop.signal.aborted) throw e;
        });
        return;
      }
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