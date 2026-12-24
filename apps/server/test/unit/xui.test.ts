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
it("accepts the verified 3.13.0 REST contract without MCP", async () => {
  const send = vi.fn(async () => Response.json({ ...ok, obj: { ...ok.obj, panelVersion: "3.13.0" } }));
  expect(await new XuiClient(endpoint, "test-token", send).status()).toEqual({ panelVersion: "3.13.0" });
  expect(send).toHaveBeenCalledTimes(1);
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
  const send = async () => Response.json({ ...ok, obj: { panelVersion: "3.13.1" } });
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

import { vlessIdentity } from "../../src/providers/panels/xui-identity.js";

function deleteHarness(withClient: boolean) {
  const key = "ab".repeat(32);
  const target = { panelGuid: crypto.randomUUID(), deviceId: 7, inboundId: 3 };
  const identity = vlessIdentity(target, key);
  let clients = withClient ? [{ ...identity }] : [];
  const status = { success: true, msg: "", obj: { panelVersion: "3.12.0", panelGuid: target.panelGuid } };
  const send = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (u.endsWith("server/status")) return Response.json(status);
    if (u.endsWith("clients/bulkDel")) { clients = []; return Response.json({ success: true, msg: "", obj: { deleted: 1 } }); }
    if (u.endsWith("inbounds/list")) return Response.json({ success: true, obj: [{ id: 3, nodeId: null, enable: true, protocol: "vless", port: 443, settings: { clients } }] });
    return Response.json({ success: false });
  });
  return { key, target, identity, client: new XuiClient(endpoint, "test-token", send), send };
}

it("deletes a client and confirms absence by readback", async () => {
  const { target, identity, client, send } = deleteHarness(true);
  await expect(client.deleteClient(target, "ab".repeat(32), identity.email)).resolves.toEqual({ removed: true });
  const del = send.mock.calls.find(([url]) => String(url).endsWith("clients/bulkDel"));
  expect(String(del?.[0])).toBe(endpoint + "panel/api/clients/bulkDel");
  expect(JSON.parse(String((del?.[1] as RequestInit)?.body))).toEqual({ emails: [identity.email], keepTraffic: false });
});

it("delete is idempotent when the client is already gone", async () => {
  const { target, identity, client, send } = deleteHarness(false);
  await expect(client.deleteClient(target, "ab".repeat(32), identity.email)).resolves.toEqual({ removed: true });
  expect(send.mock.calls.some(([url]) => String(url).endsWith("clients/bulkDel"))).toBe(false);
});

it("delete rejects a mismatched external id before any panel call", async () => {
  const { target, client, send } = deleteHarness(true);
  await expect(client.deleteClient(target, "ab".repeat(32), "other@portal")).rejects.toMatchObject({ code: "CONFLICT", message: "XUI_CONFLICT" });
  expect(send.mock.calls.some(([url]) => String(url).endsWith("clients/bulkDel"))).toBe(false);
});

it("delete keeps the result unconfirmed when the client survives readback", async () => {
  const key = "ab".repeat(32);
  const target = { panelGuid: crypto.randomUUID(), deviceId: 7, inboundId: 3 };
  const identity = vlessIdentity(target, key);
  const status = { success: true, msg: "", obj: { panelVersion: "3.12.0", panelGuid: target.panelGuid } };
  const send = vi.fn(async (url: string | URL | Request) => {
    const u = String(url);
    if (u.endsWith("server/status")) return Response.json(status);
    if (u.endsWith("clients/bulkDel")) return Response.json({ success: true, msg: "", obj: { deleted: 1 } });
    if (u.endsWith("inbounds/list")) return Response.json({ success: true, obj: [{ id: 3, nodeId: null, enable: true, protocol: "vless", port: 443, settings: { clients: [{ ...identity }] } }] });
    return Response.json({ success: false });
  });
  const client = new XuiClient(endpoint, "test-token", send);
  await expect(client.deleteClient(target, key, identity.email)).rejects.toMatchObject({ message: "XUI_UNCONFIRMED", retryable: true });
});

it("delete resolves a lost response by readback instead of blind retry", async () => {
  const key = "ab".repeat(32);
  const target = { panelGuid: crypto.randomUUID(), deviceId: 7, inboundId: 3 };
  const identity = vlessIdentity(target, key);
  const status = { success: true, msg: "", obj: { panelVersion: "3.12.0", panelGuid: target.panelGuid } };
  let gone = false;
  const send = vi.fn(async (url: string | URL | Request) => {
    const u = String(url);
    if (u.endsWith("server/status")) return Response.json(status);
    if (u.endsWith("clients/bulkDel")) { gone = true; throw new Error("private"); }
    if (u.endsWith("inbounds/list")) return Response.json({ success: true, obj: [{ id: 3, nodeId: null, enable: true, protocol: "vless", port: 443, settings: { clients: gone ? [] : [{ ...identity }] } }] });
    return Response.json({ success: false });
  });
  const client = new XuiClient(endpoint, "test-token", send);
  await expect(client.deleteClient(target, key, identity.email)).resolves.toEqual({ removed: true });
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

it("reports isolated revocation when the panel disables the removal restart", async () => {
  const send = vi.fn(async () =>
    Response.json({ success: true, msg: "", obj: { restartXrayOnClientDisable: false } }));
  const client = new XuiClient(endpoint, "test-token", send);
  await expect(client.diagnostics()).resolves.toEqual({ revocationIsolation: true });
  expect(send).toHaveBeenCalledWith(endpoint + "panel/api/setting/all", expect.objectContaining({
    method: "POST",
  }));
  expect(JSON.parse(String((send.mock.calls[0]?.[1] as RequestInit)?.body))).toEqual({});
});

it("reports a global sweep when the removal restart is enabled", async () => {
  for (const value of [true, "true"]) {
    const send = vi.fn(async () =>
      Response.json({ success: true, msg: "", obj: { restartXrayOnClientDisable: value } }));
    await expect(new XuiClient(endpoint, "test-token", send).diagnostics()).resolves.toEqual({ revocationIsolation: false });
  }
});

it.each([
  [{ mcpEnable: "false", restartXrayOnClientDisable: 1 }, { mcpEnabled: false }],
  [{ mcpEnable: "yes", restartXrayOnClientDisable: true }, { revocationIsolation: false }],
  [{ mcpEnable: false, restartXrayOnClientDisable: "false" }, { mcpEnabled: false, revocationIsolation: true }],
])("isolates malformed flags and discards private settings: %j", async (flags, expected) => {
  const send = vi.fn(async () => Response.json({ success: true, obj: { ...flags, privateSetting: "discard" } }));
  expect(await new XuiClient(endpoint, "test-token", send).diagnostics()).toEqual(expected);
  expect(send).toHaveBeenCalledTimes(1);
});

it("returns unknown when the isolation setting cannot be read", async () => {
  for (const response of [
    Response.json({ success: false }, { status: 403 }),
    Response.json({ success: true, msg: "", obj: {} }),
    Response.json({ success: true, msg: "", obj: { restartXrayOnClientDisable: "maybe" } }),
  ]) {
    const send = vi.fn(async () => response);
    await expect(new XuiClient(endpoint, "test-token", send).diagnostics()).resolves.toEqual({});
  }
});