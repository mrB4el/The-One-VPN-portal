import { expect, it, vi } from "vitest";
import { XuiClient } from "../../src/providers/panels/xui.js";
import { vlessIdentity } from "../../src/providers/panels/xui-identity.js";
import type { Options } from "../../src/providers/panels/lucx/adapter.js";

const base = "https://panel.invalid/prefix";
const target = { panelGuid: "ad5b09cb-b961-4313-a0a5-b359f9ee487a", inboundId: 7, deviceId: 12 };
const key = "ab".repeat(32);
const identity = vlessIdentity(target, key);
const ref = identity.email;
const csqtt: Options = { protocol: "CSQTT", memberCheckBase: "https://member.invalid/", memberCheckKey: "test-key" };
const member = { name: ref, active: true, link: "private-link", password: "private-password" };
const unknown = { panel: "unknown", member: "unknown" };

function stand(variant: Options = {}) {
  const lucx = !!variant.protocol;
  const owned = { email: ref, uuid: identity.id, subId: identity.subId, enable: true, inboundIds: [7] };
  const state = {
    guid: target.panelGuid,
    clients: [owned],
    owned,
    members: [member] as unknown,
    fail: "" as string,
    rowEnabled: true,
  };
  const calls: string[] = [];
  const send = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const path = url.split("/panel/api/")[1] ?? url;
    calls.push(`${init?.method ?? "GET"} ${path}`);
    if (state.fail && path.endsWith(state.fail)) throw new Error("private transport detail");
    if (url === "https://member.invalid/api/clients") return Response.json(state.members);
    const reply = (obj: unknown) => Response.json({ success: true, obj });
    if (path === "server/status") {
      return reply({ panelVersion: lucx ? "3.12.0-lucx.434" : "3.12.0", panelGuid: state.guid });
    }
    if (path === "inbounds/list") {
      const clients = state.clients.map(({ uuid, inboundIds: _, ...c }) => ({ ...c, id: uuid }));
      return reply([{ id: 7, enable: state.rowEnabled, port: 443, protocol: lucx ? "csqtt" : "vless",
        settings: { clients } }]);
    }
    if (path === "clients/list" && lucx) return reply(state.clients);
    throw new Error("unexpected");
  });
  return { api: new XuiClient(base, "test-token", send, variant), state, calls, send };
}

const panelReads = ["GET server/status", "GET inbounds/list"];
const lucxReads = [...panelReads, "GET clients/list"];
const memberRead = "GET https://member.invalid/api/clients";

it.each([[true, "enabled"], [false, "disabled"], [undefined, "missing"]] as const)(
  "observes a VLESS client (enable=%s) with panel reads only", async (enable, panel) => {
    const { api, state, calls } = stand();
    if (enable === undefined) state.clients = [];
    else state.owned.enable = enable;
    expect(await api.observeDevice(target, key, ref)).toEqual({ panel, member: "not_applicable" });
    expect(calls).toEqual(panelReads);
  },
);

it.each([
  [true, true, "enabled", "present"],
  [false, true, "disabled", "present"],
  [undefined, true, "missing", "present"],
  [undefined, false, "missing", "absent"],
  [true, false, "enabled", "absent"],
] as const)("reports CSQTT panel (enable=%s) and member (%s) independently", async (enable, present, panel, seen) => {
  const { api, state, calls } = stand(csqtt);
  if (enable === undefined) state.clients = [];
  else state.owned.enable = enable;
  if (!present) state.members = [];
  expect(await api.observeDevice(target, key, ref)).toEqual({ panel, member: seen });
  expect(calls).toEqual([...lucxReads, memberRead]);
});

it.each([
  ["request fails", (s: ReturnType<typeof stand>["state"]) => { s.fail = "api/clients"; }],
  ["response is malformed", (s: ReturnType<typeof stand>["state"]) => { s.members = { detail: "private" }; }],
  ["entries are duplicated", (s: ReturnType<typeof stand>["state"]) => { s.members = [member, member]; }],
])("keeps the panel result when the member %s", async (_, breakIt) => {
  const { api, state } = stand(csqtt);
  breakIt(state);
  expect(await api.observeDevice(target, key, ref)).toEqual({ panel: "enabled", member: "unknown" });
});

it("reports an unconfigured member check as unknown", async () => {
  const { api, calls } = stand({ protocol: "CSQTT", native: true });
  expect(await api.observeDevice(target, key, ref)).toEqual({ panel: "enabled", member: "unknown" });
  expect(calls).toEqual(lucxReads);
});

for (const [name, variant] of [["VLESS", {}], ["CSQTT", csqtt]] as const) {
  const failed = variant === csqtt ? unknown : { panel: "unknown", member: "not_applicable" };

  it(`rejects a mismatched or invalid ${name} binding before any request`, async () => {
    const { api, send } = stand(variant);
    expect(await api.observeDevice(target, key, "other")).toEqual(failed);
    expect(await api.observeDevice({ ...target, deviceId: 13 }, key, ref)).toEqual(failed);
    expect(await api.observeDevice({ ...target, panelGuid: "bad" }, key, ref)).toEqual(failed);
    expect(await api.observeDevice(target, "bad", ref)).toEqual(failed);
    expect(send).not.toHaveBeenCalled();
  });

  it.each(["server/status", "inbounds/list"])(`hides ${name} %s failures and skips the member check`, async path => {
    const { api, state, calls } = stand(variant);
    state.fail = path;
    expect(await api.observeDevice(target, key, ref)).toEqual(failed);
    expect(calls).not.toContain(memberRead);
  });

  it(`does not trust a ${name} panel with another GUID or a disabled inbound`, async () => {
    for (const change of [{ guid: crypto.randomUUID() }, { rowEnabled: false }]) {
      const { api, state, calls } = stand(variant);
      Object.assign(state, change);
      expect(await api.observeDevice(target, key, ref)).toEqual(failed);
      expect(calls).not.toContain(memberRead);
    }
  });

  it(`reports ${name} ownership conflicts as unknown`, async () => {
    const { api, state, calls } = stand(variant);
    const own = state.owned;
    for (const clients of [[own, own], [{ ...own, uuid: "foreign" }], [{ ...own, subId: "foreign" }],
      [{ ...own, email: "foreign" }]]) {
      state.clients = clients;
      expect(await api.observeDevice(target, key, ref)).toEqual(failed);
    }
    expect(calls).not.toContain(memberRead);
    expect(calls.every(call => call.startsWith("GET "))).toBe(true);
  });

  it(`sends nothing for an already cancelled ${name} observation`, async () => {
    const { api, send } = stand(variant);
    expect(await api.observeDevice(target, key, ref, AbortSignal.abort())).toEqual(failed);
    expect(send).not.toHaveBeenCalled();
  });
}

it("discards the observation when cancelled during the member read", async () => {
  const { api, send } = stand(csqtt);
  const abort = new AbortController();
  const transport = send.getMockImplementation()!;
  send.mockImplementation(async (input, init) => {
    if (String(input).startsWith("https://member.invalid/")) abort.abort();
    return transport(input, init);
  });
  expect(await api.observeDevice(target, key, ref, abort.signal)).toEqual(unknown);
});
