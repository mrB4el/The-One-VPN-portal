import { expect, it, vi } from "vitest";
import { probeSwg } from "../../src/providers/panels/swg-health.js";
// Shape from upstream API.md; aggregate counts are not evidence of revocation.
const body = {
  status: "ok",
  version: "1.8.4-beta",
  nodes: { total: 5, online: 5 },
  peers: { total: 27, online: 20 },
};
it("checks only the public endpoint under a configured prefix and returns no counts", async () => {
  const send = vi.fn(async () => Response.json(body));
  expect(await probeSwg("https://panel.invalid/prefix", send)).toEqual({
    version: body.version,
    reviewedVersion: false,
  });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith(
    "https://panel.invalid/prefix/api/v1/health",
    expect.objectContaining({
      method: "GET",
      redirect: "error",
      credentials: "omit",
      headers: { accept: "application/json" },
      signal: expect.any(AbortSignal),
    }),
  );
});
it("identifies the reviewed release without granting capabilities", async () => {
  expect(
    await probeSwg("https://panel.invalid/", async () =>
      Response.json({ ...body, version: "1.8.13-beta" }),
    ),
  ).toEqual({ version: "1.8.13-beta", reviewedVersion: true });
});
it("rejects credentials, query, fragments and plaintext before fetching", async () => {
  const send = vi.fn();
  for (const input of [
    "http://panel.invalid",
    "https://user@panel.invalid",
    "https://panel.invalid/?key=abc",
    "https://panel.invalid/#x",
  ])
    await expect(probeSwg(input, send)).rejects.toThrow("INVALID_URL");
  expect(send).not.toHaveBeenCalled();
});
it("does not trust bad counts, oversized bodies, redirects or raw server errors", async () => {
  for (const response of [
    Response.json({ ...body, peers: { online: 2, total: 1 } }),
    Response.json({ ...body, extra: "a".repeat(9000) }),
    Response.redirect("https://other.invalid"),
    new Response("private", { status: 503 }),
    Response.json({ status: "ok" }),
  ]) {
    await expect(
      probeSwg("https://panel.invalid", async () => response),
    ).rejects.toThrow(/^SWG_HEALTH_FAILED$/);
  }
});
