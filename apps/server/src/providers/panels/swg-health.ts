import { z } from "zod";
const counts = z
  .object({
    total: z.number().int().nonnegative(),
    online: z.number().int().nonnegative(),
  })
  .refine((c) => c.online <= c.total);
const health = z.object({
  status: z.literal("ok"),
  version: z
    .string()
    .max(64)
    .regex(/^v?\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/),
  nodes: counts,
  peers: counts,
});

// Operator CLI only: never expose arbitrary target URLs through a portal endpoint.
export async function probeSwg(base: string, send = fetch) {
  const url = URL.parse(base);
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error("INVALID_URL");
  url.pathname = url.pathname.replace(/\/+$/, "") + "/api/v1/health";
  try {
    const res = await send(url.href, {
      method: "GET",
      redirect: "error",
      credentials: "omit",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(5000),
    });
    if (
      res.status !== 200 ||
      !res.body ||
      !/^application\/json(?:;|$)/i.test(res.headers.get("content-type") ?? "")
    ) {
      await res.body?.cancel();
      throw new Error();
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 8192) {
        await reader.cancel();
        throw new Error();
      }
      chunks.push(value);
    }
    const { version } = health.parse(
      JSON.parse(Buffer.concat(chunks).toString("utf8")),
    );
    return { version, reviewedVersion: version === "1.8.13-beta" };
  } catch {
    throw new Error("SWG_HEALTH_FAILED");
  }
}
