import { probeSwg } from "../providers/panels/swg-health.js";
try {
  if (process.argv.length !== 3) throw new Error("INVALID_URL");
  console.log(JSON.stringify(await probeSwg(process.argv[2]!)));
} catch (e) {
  console.error(
    e instanceof Error && e.message === "INVALID_URL"
      ? "Usage: node dist/cli/swg-health.js https://panel.example"
      : "SWG_HEALTH_FAILED",
  );
  process.exitCode = 1;
}
