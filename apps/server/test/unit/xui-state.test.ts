import { expect, it, vi } from "vitest";
import { XuiClient } from "../../src/providers/panels/xui.js";
import { vlessIdentity } from "../../src/providers/panels/xui-identity.js";
import { allPanelGroup, policyAllows, policyGroups } from "../../src/services/xui-groups.js";

const base = "https://panel.invalid/prefix";
const target = { panelGuid: "ad5b09cb-b961-4313-a0a5-b359f9ee487a", inboundId: 7, deviceId: 12 };
const key = "ab".repeat(32);
const identity = vlessIdentity(target, key);
const ref = identity.email;
const reply = (obj: unknown) => Response.json({ success: true, obj });

it("maps a panel to all users by default and to any selected IdP group", () => {
  const assigned = (provider: string, group: string) => provider === "default" && group === "Managers";
  expect(policyAllows({provider:"*",group:"All",accessGroups:[allPanelGroup]}, assigned)).toBe(false);
  expect(policyAllows({provider:"*",group:"All",accessGroups:[allPanelGroup]}, assigned, true)).toBe(true);
  expect(policyAllows({
    provider:"default", group:"Employees",
    accessGroups:[{provider:"default",group:"Employees"},{provider:"default",group:"Managers"}],
  }, assigned, true)).toBe(true);
  expect(policyAllows({provider:"default",group:"Employees"}, assigned)).toBe(false);
  expect(policyGroups({provider:"default",group:"Employees"})).toEqual([{provider:"default",group:"Employees"}]);
});

function stand(mode: "ok" | "lost" | "noop" | "rejected" | "replaced" = "ok") {
  const client = { ...identity, enable: true as boolean };
  const row = { id: 7, enable: true, port: 443, protocol: "vless", settings: { clients: [client] } };
  const updates: unknown[] = [];
  const send = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url).split("/panel/api/")[1];
    if (path === "server/status") return reply({ panelVersion: "3.12.0", panelGuid: target.panelGuid });
    if (path === "inbounds/list") return reply([row]);
    if (path === `clients/update/${ref}?inboundIds=7` && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      updates.push(body);
      if (mode === "noop") return reply(null);
      client.enable = body.enable;
      if (mode === "lost") throw new Error("lost private response");
      if (mode === "replaced") client.id = "another-client";
      if (mode === "rejected") return Response.json({ success: false, msg: "private failure" });
      return reply(null);
    }
    throw new Error("unexpected");
  });
  return { api: new XuiClient(base, "test-token", send), send, updates, row, client };
}

it("suspends and explicitly resumes once each, preserving credentials and reporting only panel state", async () => {
  const { api, send, updates, client } = stand();
  for (const action of ["suspend", "suspend", "resume", "resume"] as const) {
    expect(await api.setVlessState(target, key, ref, action)).toEqual({ panelEnabled: action === "resume" });
    expect(send.mock.calls.at(-1)?.[0]).toBe(base + "/panel/api/inbounds/list");
  }
  expect(updates).toEqual([{ enable: false }, { enable: true }]);
  expect(client).toEqual(identity);
});
it("reconciles an accepted change after transport loss without replaying it", async () => {
  const { api, updates } = stand("lost");
  expect(await api.setVlessState(target, key, ref, "suspend")).toEqual({ panelEnabled: false });
  expect(updates).toHaveLength(1);
});

it.each([["noop", "XUI_UNCONFIRMED"], ["replaced", "XUI_CONFLICT"], ["rejected", "XUI_RESPONSE"]] as const)(
  "does not confirm a %s update", async (mode, message) => {
    const { api, updates } = stand(mode);
    await expect(api.setVlessState(target, key, ref, "suspend")).rejects.toMatchObject({ message });
    expect(updates).toHaveLength(1);
  },
);

it("never writes to missing, mismatched, or duplicate clients, even if disabled", async () => {
  const { api, row, updates, client, send } = stand();
  await expect(api.setVlessState(target, key, "other", "resume")).rejects.toThrow("XUI_CONFLICT");
  expect(send).not.toHaveBeenCalled();
  client.enable = false;
  for (const list of [[], [client, client], [{ ...client, id: "foreign" }], [{ ...client, subId: "foreign" }]]) {
    row.settings.clients = list;
    await expect(api.setVlessState(target, key, ref, "resume")).rejects.toThrow(/^XUI_(CONFLICT|UNCONFIRMED)$/);
  }
  expect(updates).toHaveLength(0);
});

it("refuses stale policy before resume or after a concurrent cancellation", async () => {
  const { api, client, updates, send } = stand();
  client.enable = false;
  const abort = new AbortController();
  abort.abort();
  await expect(api.setVlessState(target, key, ref, "resume", abort.signal)).rejects.toThrow("XUI_CANCELLED");
  expect(send).not.toHaveBeenCalled();
  expect(updates).toHaveLength(0);
});
it("checks cancellation after inventory and before a resume POST", async () => {
  const { api, client, row, updates, send } = stand();
  client.enable = false;
  const abort = new AbortController();
  send.mockResolvedValueOnce(reply({ panelVersion: "3.12.0", panelGuid: target.panelGuid }))
    .mockImplementationOnce(async () => { abort.abort(); return reply([row]); });
  await expect(api.setVlessState(target, key, ref, "resume", abort.signal)).rejects.toThrow("XUI_CANCELLED");
  expect(updates).toHaveLength(0);
});
