import { ApiError } from "../errors.js";
import { XuiClient } from "../providers/panels/xui.js";

try {
  const [, , base, mode] = process.argv;
  if (!base || process.argv.length > 4 || (mode !== undefined && mode !== "--inbounds")) {
    throw new ApiError("INVALID_REQUEST", "XUI_CONFIG", 400);
  }
  const client = new XuiClient(base, process.env.XUI_TOKEN ?? "");
  console.log(JSON.stringify(mode === "--inbounds" ? await client.listInbounds() : await client.status()));
} catch (error) {
  console.error(error instanceof ApiError ? error.message : "XUI_FAILED");
  process.exitCode = 1;
}
