import { expect, it, vi } from "vitest";
import { XuiClient } from "../../src/providers/panels/xui.js";

const base = "https://panel.invalid/prefix";
const target = {
  panelGuid: "ad5b09cb-b961-4313-a0a5-b359f9ee487a", inboundId: 7, deviceId: 12,
};
const key = "ab".repeat(32);
const row = { id: 7, enable: true, port: 443, protocol: "vless" };
const reply = (obj: unknown) => Response.json({ success: true, obj });
type Client = { email: string; subId: string; id: string; enable: boolean };
function panel(mode: "ok" | "lost" | "noop" | "denied" = "ok") {
  const clients: Client[] = [];
  const writes: Client[] = [];
  const send = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    switch (String(url).split("/panel/api/")[1]) {
      case "server/status": return reply({ panelVersion: "3.12.0", panelGuid: target.panelGuid });
      case "inbounds/list": return reply([{ ...row, settings: { clients } }]);
      case "clients/add": {
        const body = JSON.parse(String(init?.body));
        writes.push(body.client);
        if (mode === "denied") return Response.json({ success: false, msg: "private" });
        if (mode !== "noop") clients.push(body.client);
        if (mode === "lost") throw new Error("lost private response");
        return reply(null);
      }
      default: throw new Error("unexpected request");
    }
  });
  const connect = () => new XuiClient(base, "test-token", send);
  return { connect, send, writes, clients };
}

it("creates once, verifies readback and recognizes ownership across instances", async () => {
  const { connect, send, writes } = panel();
  const first = await connect().ensureVless(target, key);
  expect(first).toEqual({ externalResourceId: expect.stringMatching(/^portal-[a-f0-9]{32}$/) });
  expect(writes[0]).toEqual({ email: first.externalResourceId, id: expect.stringMatching(/^[a-f0-9-]{36}$/),
    subId: expect.stringMatching(/^[a-f0-9]{32}$/), enable: true });
  const post = send.mock.calls.find(([url]) => String(url).endsWith("clients/add"))![1]!;
  expect(post).toMatchObject({ method: "POST", redirect: "manual", headers: { "content-type": "application/json" } });
  expect(JSON.parse(String(post.body))).toEqual({ inboundIds: [7], client: writes[0] });
  expect(send.mock.calls.at(-1)?.[0]).toBe(base + "/panel/api/inbounds/list");
  expect(await connect().ensureVless(target, key)).toEqual(first);
  expect(writes).toHaveLength(1);
});
it("reconciles an accepted POST after a lost response without writing twice", async () => {
  const { connect, writes } = panel("lost");
  const result = await connect().ensureVless(target, key);
  expect(result).toEqual({ externalResourceId: writes[0]!.email });
  expect(await connect().ensureVless(target, key)).toEqual(result);
  expect(writes).toHaveLength(1);
});

it.each(["noop", "denied"] as const)("never trusts a %s response", async mode => {
  const { connect, writes } = panel(mode);
  await expect(connect().ensureVless(target, key)).rejects.toThrow(
    mode === "noop" ? /^XUI_UNCONFIRMED$/ : /^XUI_RESPONSE$/);
  expect(writes).toHaveLength(1);
});

it("does not adopt, duplicate or reactivate conflicting clients", async () => {
  const { connect, clients, writes } = panel();
  await connect().ensureVless(target, key);
  const owned = clients[0]!;
  for (const changes of [{ id: "foreign" }, { subId: "foreign" }, { email: "foreign" },
    { enable: false }, { email: owned.email.toUpperCase() }]) {
    clients[0] = { ...owned, ...changes };
    await expect(connect().ensureVless(target, key)).rejects.toMatchObject({ code: "CONFLICT", retryable: false });
  }
  clients[0] = owned;
  await expect(connect().ensureVless(target, "cd".repeat(32))).rejects.toThrow("XUI_CONFLICT");
  clients.push(owned);
  await expect(connect().ensureVless(target, key)).rejects.toThrow("XUI_CONFLICT");
  expect(writes).toHaveLength(1);
});

it("refuses an ambiguous inventory or an extra binding", async () => {
  const { connect, send, writes, clients } = panel();
  await connect().ensureVless(target, key);
  const current = { ...row, settings: { clients } };
  for (const other of [current, { ...current, id: 8 }]) {
    send.mockResolvedValueOnce(reply({ panelVersion: "3.12.0", panelGuid: target.panelGuid }))
      .mockResolvedValueOnce(reply([current, other]));
    await expect(connect().ensureVless(target, key)).rejects.toThrow("XUI_CONFLICT");
  }
  expect(writes).toHaveLength(1);
});

it("fails before mutation on invalid key, wrong panel, missing, remote or disabled target", async () => {
  const { connect, send, writes } = panel();
  await expect(connect().ensureVless(target, "")).rejects.toThrow("XUI_CONFIG");
  expect(send).not.toHaveBeenCalled();
  await expect(connect().ensureVless({ ...target, panelGuid: target.panelGuid.replace(/^a/, "b") }, key))
    .rejects.toThrow("XUI_PANEL");
  for (const change of [{ id: 9 }, { nodeId: 7 }, { enable: false }, { protocol: "trojan" }]) {
    send.mockResolvedValueOnce(reply({ panelVersion: "3.12.0", panelGuid: target.panelGuid }))
      .mockResolvedValueOnce(reply([{ ...row, ...change, settings: { clients: [] } }]));
    await expect(connect().ensureVless(target, key)).rejects.toThrow("XUI_TARGET");
  }
  expect(writes).toHaveLength(0);
});
it("pins the original assignment even when the caller edits the input during I/O", async () => {
  const { connect, writes } = panel();
  const mutable = { ...target };
  const pending = connect().ensureVless(mutable, key);
  mutable.inboundId = 99;
  await expect(pending).resolves.toHaveProperty("externalResourceId");
  expect(writes).toHaveLength(1);
});

it("uses distinct credentials per device and reproduces them after an uncertain write", async () => {
  const { connect, writes } = panel("noop");
  for (const deviceId of [12, 12, 13]) {
    await expect(connect().ensureVless({ ...target, deviceId }, key)).rejects.toThrow("XUI_UNCONFIRMED");
  }
  expect(writes[0]).toEqual(writes[1]);
  for (const field of ["id", "email", "subId"] as const) expect(writes[0]![field]).not.toBe(writes[2]![field]);
});
const options = {
  base: "https://sub.invalid/links/", encryptionKey: "fe".repeat(32),
  userId: 14, backendId: 3, deviceId: 17, assignmentId: 99, version: 1,
};

it("verifies a single VLESS link without forwarding panel credentials and returns only ciphertext", async () => {
  const { connect, clients, send } = panel();
  const { externalResourceId } = await connect().ensureVless(target, key);
  const client = clients[0]!;
  const config = `vless://${client.id}@vpn.invalid:443?security=tls#test`;
  const fetchLink = vi.fn(async () => new Response(Buffer.from(config).toString("base64")));
  const cipher = await connect().sealSubscription(target, key, { ...options, externalResourceId }, fetchLink);
  expect(cipher).toMatch(/^v2\.[\w-]{16}\.[\w-]+\.[\w-]{22}$/);
  expect(cipher).not.toContain(client.subId);
  expect(fetchLink).toHaveBeenCalledWith(options.base + client.subId, expect.objectContaining({
    method: "GET", credentials: "omit", redirect: "manual", signal: expect.any(AbortSignal),
    headers: { accept: "text/plain" },
  }));
  expect(send.mock.calls.at(-1)?.[0]).toBe(base + "/panel/api/inbounds/list");
});
it("refuses credential reuse and unsafe or mismatched subscription bases before fetching", async () => {
  const { connect } = panel();
  const ref = await connect().ensureVless(target, key);
  const send = vi.fn(async () => new Response(""));
  for (const bad of [{ encryptionKey: key.toUpperCase() }, { base: "http://sub.invalid/links/" },
    { base: "https://sub.invalid/path/?query" }, { base: "https://user@sub.invalid/path/" },
    { externalResourceId: "foreign" }, { version: -1 }]) {
    await expect(connect().sealSubscription(target, key, { ...options, ...ref, ...bad }, send))
      .rejects.toThrow(/^XUI_SUB_CONFIG$/);
  }
  expect(send).not.toHaveBeenCalled();
});

it("does not create on lookup or seal a subscription disabled during fetch", async () => {
  const { connect, clients, writes } = panel();
  const send = vi.fn(async () => {
    const client = clients[0]!;
    client.enable = false;
    return new Response(Buffer.from(`vless://${client.id}@vpn.invalid:443`).toString("base64"));
  });
  await expect(connect().sealSubscription(target, key, { ...options, externalResourceId: "absent" }, send))
    .rejects.toThrow("XUI_UNCONFIRMED");
  expect(writes).toHaveLength(0);
  const ref = await connect().ensureVless(target, key);
  await expect(connect().sealSubscription(target, key, { ...options, ...ref }, send)).rejects.toThrow("XUI_CONFLICT");
  expect(send).toHaveBeenCalledOnce();
});

it("refuses redirects, foreign or extra links and malformed data without disclosing the URL", async () => {
  const { connect, clients } = panel();
  const ref = await connect().ensureVless(target, key);
  const link = `vless://${clients[0]!.id}@vpn.invalid:443`;
  const encoded = (text: string) => new Response(Buffer.from(text).toString("base64"));
  for (const response of [Response.redirect(options.base), encoded("vless://foreign@vpn.invalid:443"),
    encoded(link + "\n" + link), encoded(link.replace("vless", "trojan")), Response.json({ link }),
    new Response("x".repeat(16385)), new Response("invalid"), null]) {
    await expect(connect().sealSubscription(target, key, { ...options, ...ref }, async url => {
      if (!response) throw new Error(String(url));
      return response;
    })).rejects.toThrow(/^XUI_SUB_UNVERIFIED$/);
  }
});
