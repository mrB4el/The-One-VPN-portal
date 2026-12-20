import { expect, it, vi } from "vitest";
import { XuiClient } from "../../src/providers/panels/xui.js";

// v3.12.0 OpenAPI get_panel_api_server_status → Status.panelVersion.
const endpoint = "https://panel.invalid/prefix/";
const ok = { success: true, msg: "", obj: { panelVersion: "3.12.0", panelGuid: "private" } };
it("authenticates under the panel prefix without returning private fields", async () => {
  const send = vi.fn(async () => Response.json(ok));
  expect(await new XuiClient(endpoint, "test-token", send).status()).toEqual({ panelVersion: "3.12.0" });
  expect(send).toHaveBeenCalledWith(endpoint + "panel/api/server/status", expect.objectContaining({
    method: "GET", redirect: "manual", credentials: "omit", signal: expect.any(AbortSignal),
    headers: expect.objectContaining({ authorization: "Bearer test-token" }),
  }));
});
it("requires HTTPS except for the exact local stand", async () => {
  const send = vi.fn(async () => Response.json(ok));
  for (const url of ["http://panel.invalid", "http://127.0.0.1:2053.evil", "http://127.0.0.1:2054",
    "https://user:pass@panel.invalid", endpoint + "?secret", endpoint + "#fragment"]) {
    expect(() => new XuiClient(url, "test-token", send)).toThrow("XUI_CONFIG");
  }
  expect(() => new XuiClient(endpoint, "bad\ntoken", send)).toThrow("XUI_CONFIG");
  expect(send).not.toHaveBeenCalled();
  await new XuiClient("http://127.0.0.1:2053", "test-token", send).status();
  expect(send).toHaveBeenCalledOnce();
});

it.each([
  [401, "XUI_AUTH", false], [403, "XUI_SCOPE", false], [302, "XUI_RESPONSE", false],
  [429, "XUI_HTTP", true], [503, "XUI_HTTP", true],
] as const)("classifies HTTP %s before parsing the envelope", async (code, message, retryable) => {
  const client = new XuiClient(endpoint, "test-token", async () => Response.json(ok, { status: code }));
  await expect(client.status()).rejects.toMatchObject({ message, retryable });
});

it("rejects unsafe responses without echoing diagnostics", async () => {
  for (const response of [Response.json({ ...ok, success: false, msg: "private" }),
    Response.json({ ...ok, obj: {} }), new Response(JSON.stringify(ok)), Response.redirect(endpoint),
    Response.json({ ...ok, extra: "a".repeat(65536) }),
    new Response("private", { headers: { "content-type": "application/json" } })]) {
    await expect(new XuiClient(endpoint, "test-token", async () => response).status())
      .rejects.toThrow(/^XUI_RESPONSE$/);
  }
});

it("refuses an unreviewed release", async () => {
  const send = async () => Response.json({ ...ok, obj: { panelVersion: "3.13.0" } });
  await expect(new XuiClient(endpoint, "test-token", send).status())
    .rejects.toMatchObject({ code: "BACKEND_UNSUPPORTED", message: "XUI_VERSION", retryable: false });
});

it("sanitizes transport errors", async () => {
  const send = async () => { throw new Error("private"); };
  await expect(new XuiClient(endpoint, "test-token", send).status())
    .rejects.toMatchObject({ message: "XUI_NETWORK", retryable: true });
});
// OpenAPI get_panel_api_inbounds_list: do not expose the vendor payload.
const local = { id: 1, nodeId: null, enable: true, protocol: "vless", port: 443 };
const remote = { id: 2, nodeId: 7, enable: false, protocol: "trojan", port: 8443 };
function inventory(obj: unknown, version = ok) {
  const send = vi.fn(async (url: string | URL | Request) =>
    Response.json(String(url).endsWith("server/status") ? version : { success: true, obj }),
  );
  return { client: new XuiClient(endpoint, "test-token", send), send };
}

it("reads only reviewed inbound metadata, preserving disabled and remote rows", async () => {
  const { client, send } = inventory([{
    ...local, clientStats: [{ email: "private" }], settings: { clients: [{ id: "private" }] },
    streamSettings: { privateKey: "private" }, remark: "private", tag: "private",
  }, remote]);
  expect(await client.listInbounds()).toEqual([local, remote]);
  expect(send.mock.calls.map(([url]) => url)).toEqual([
    endpoint + "panel/api/server/status", endpoint + "panel/api/inbounds/list",
  ]);
});
it("rejects the whole inventory on ambiguous or malformed rows", async () => {
  for (const bad of [{ ...remote, id: local.id }, { ...remote, id: 2 ** 53 },
    { ...remote, nodeId: -1 }, { ...remote, protocol: "private" },
    { ...remote, enable: "true" }, { ...remote, port: 65536 }]) {
    await expect(inventory([local, bad]).client.listInbounds()).rejects.toThrow(/^XUI_RESPONSE$/);
  }
});

it("distinguishes empty from absent inventory", async () => {
  expect(await inventory([]).client.listInbounds()).toEqual([]);
  await expect(inventory(null).client.listInbounds()).rejects.toThrow(/^XUI_RESPONSE$/);
});

it("stops before inventory on an incompatible panel", async () => {
  const { client, send } = inventory([], { ...ok, obj: { ...ok.obj, panelVersion: "4.0.0" } });
  await expect(client.listInbounds()).rejects.toThrow(/^XUI_VERSION$/);
  expect(send).toHaveBeenCalledOnce();
});

it("bounds the larger client-bearing inventory independently of status", async () => {
  const row = (n: number) => ({
    ...local,
    settings: { clients: [{ comment: "a".repeat(n) }] },
  });
  expect(await inventory([row(70000)]).client.listInbounds()).toEqual([local]);
  await expect(inventory([row(1048576)]).client.listInbounds()).rejects.toThrow(
    /^XUI_RESPONSE$/,
  );
});
it("normalizes the omitted nodeId seen on local 3X-UI 3.12.0 inbounds", async () => {
  const { nodeId, ...withoutNode } = local;
  expect(await inventory([withoutNode]).client.listInbounds()).toEqual([local]);
});

it("does not enumerate inbounds on a different panel", async () => {
  const send = vi.fn(async () => Response.json(ok));
  await expect(
    new XuiClient(endpoint, "test-token", send).listInbounds(
      crypto.randomUUID(),
    ),
  ).rejects.toThrow("XUI_PANEL");
  expect(send).toHaveBeenCalledTimes(1);
});
