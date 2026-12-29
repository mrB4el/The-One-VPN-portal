import { z } from "zod";
import { ApiError } from "../../errors.js";
import { encryptVlessUrl } from "./3xui/subscription.js";
import type { vlessIdentity } from "./xui-identity.js";

const positive = z.number().int().safe().positive();
const options = z.object({
  base: z.string().max(1900).optional(), encryptionKey: z.string().regex(/^[a-f0-9]{64}$/i),
  userId: positive, backendId: positive, deviceId: positive, assignmentId: positive,
  version: z.number().int().safe().nonnegative(), externalResourceId: z.string(),
});
export type SubscriptionOptions = z.infer<typeof options>;

// Only a trusted operator may set this base. Never use a URL from panel JSON.
export async function fetchAndSeal(
  input: SubscriptionOptions, client: ReturnType<typeof vlessIdentity>,
  fetchLink: typeof fetch,
) {
  const parsed = options.safeParse(input);
  const base = input.base;
  const url = typeof base === "string" ? URL.parse(base) : null;
  if (!parsed.success || !url || !base || url.protocol !== "https:" || url.username || url.password ||
      url.href !== base || !/^\/[A-Za-z0-9_/-]*\/$/.test(url.pathname) ||
      /[?#]/.test(base) || input.externalResourceId !== client.email) {
    throw new ApiError("INVALID_REQUEST", "XUI_SUB_CONFIG", 400);
  }
  const link = base + client.subId;
  try {
    const response = await fetchLink(link, {
      method: "GET", credentials: "omit", redirect: "manual", signal: AbortSignal.timeout(5000),
      headers: { accept: "text/plain" },
    });
    if (response.status !== 200 || !response.body ||
        !/^text\/plain(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
      await response.body?.cancel();
      throw new Error();
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 16384) { await reader.cancel(); throw new Error(); }
      chunks.push(value);
    }
    const encoded = Buffer.concat(chunks).toString("utf8").trim();
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.toString("base64") !== encoded) throw new Error();
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
    const config = URL.parse(raw);
    if (/\s/.test(raw) || !config || config.protocol !== "vless:" || !config.hostname || !config.port ||
        config.username !== client.id || config.password) throw new Error();
    return encryptVlessUrl(input.encryptionKey, link, { ...parsed.data });
  } catch {
    throw new ApiError("BACKEND_UNAVAILABLE", "XUI_SUB_UNVERIFIED", 502);
  }
}
