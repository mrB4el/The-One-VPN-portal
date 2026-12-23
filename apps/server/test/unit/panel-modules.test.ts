import { readFileSync } from "node:fs";
import { it, expect } from "vitest";
import { createPanelModules, type PanelModule } from "../../src/providers/panels/modules.js";

it("runs login planners in registration order in the original transaction and propagates errors", async () => {
  const calls: string[] = [];
  const tx = {} as import("@prisma/client").Prisma.TransactionClient;
  const modules = createPanelModules(["one", "two", "three"].map(kind => ({kind,
    async planLogin(client, id) {
      expect(client).toBe(tx);
      expect(id).toBe(17);
      calls.push(kind);
      if (kind === "two") throw Error("rollback");
    },
  })));
  expect(typeof modules.planLogin).toBe("function");
  await expect(modules.planLogin(tx,17)).rejects.toThrow("rollback");
  expect(calls).toEqual(["one", "two"]);
});

it("refuses ambiguous module registration", () => {
  expect(() => createPanelModules([{kind:"one"},{kind:"one"}])).toThrow();
});

it("refuses empty and padded module kinds", () => {
  expect(() => createPanelModules([{kind:""}])).toThrow();
  expect(() => createPanelModules([{kind:" one "}])).toThrow();
});

it("rejects device management without a durable per-device revocation policy", () => {
  expect(() => createPanelModules([{kind:"unregistered", devices:{resolve: () => undefined}}]))
    .toThrow(/device suspension/i);
});

it("rejects device management without a worker handler", () => {
  expect(() => createPanelModules([{kind:"3xui", devices:{resolve: () => undefined}}]))
    .toThrow(/worker handler/i);
});

it("rejects device management without a device resolver", () => {
  expect(() => createPanelModules([{
    kind:"3xui",
    work: async () => "IDLE",
    devices: {} as PanelModule["devices"],
  }])).toThrow(/device resolver/i);
});

it("accepts a device module with policy, resolver and worker handler", () => {
  expect(() => createPanelModules([{
    kind:"3xui",
    work: async () => "IDLE",
    devices:{resolve: () => undefined},
  }])).not.toThrow();
});

it("dispatches workers only to the registered panel kind", async () => {
  const calls: number[] = [];
  const registry = createPanelModules([{kind:"reference", async work(panel) { calls.push(panel.id); return "DONE"; }}]);
  const panel = {id:17,kind:"reference",enabled:true} as import("@prisma/client").Backend;
  expect(typeof registry.work).toBe("function");
  expect(await registry.work(panel)).toBe("DONE");
  expect(await registry.work({...panel,enabled:false})).toBe("IDLE");
  expect(await registry.work({...panel,kind:"unknown"})).toBe("UNSUPPORTED");
  expect(calls).toEqual([17]);
});

it("scopes reservation markers and credential namespaces to their provider", () => {
  const registry = createPanelModules([
    {kind:"one", credentialsPrefix:"one:", reserved: policy => policy === "slot"},
    {kind:"two", subscription: () => ({kind:"file", open: () => "test"})},
  ]);
  expect(registry.reserved("one", "slot")).toBe(true);
  expect(registry.reserved("two", "slot")).toBe(false);
  const context = {assignment:{backend:{kind:"two", credentialsRef:"one:target"}}};
  expect(registry.subscription(context as Parameters<typeof registry.subscription>[0])).toBeUndefined();
});

it("skips stale kinds and continues after worker failure until cancellation", async () => {
  const {panelRunner} = await import("../../src/workers/panels.js");
  const stop = new AbortController();
  const results: string[] = [];
  const db = {backend:{async findUniqueOrThrow({where}:{where:{id:number}}) {
    return {id:where.id, enabled:true, kind:where.id === 1 ? "other" : "one"};
  }}} as unknown as import("@prisma/client").PrismaClient;
  await panelRunner(db, [{kind:"one", async poll() { return [1,2,3,4].map(id => ({id})); },
    async work(panel) { if (panel.id === 2) throw Error(); return "DONE"; },
  }]).watch(stop.signal, (id, status) => { results.push(status); if (id === 3) stop.abort(); });
  expect(results).toEqual(["UNSUPPORTED", "WORKER_ERROR", "DONE"]);
});

it.each(["src/routes/panel-assignments.ts", "src/workers/panels.ts", "src/services/subscription.ts", "src/app.ts", "src/config.ts", "src/services/setup.ts", "src/index.ts", "../web/src/pages/Admin.tsx",
  "../web/src/features/AssignPanel.tsx", "src/routes/subscriptions.ts", "src/routes/me.ts", "src/routes/devices.ts", "../web/src/pages/Me.tsx", "../web/src/features/DeviceSlots.tsx",
  "src/routes/admin.ts", "src/services/session.ts", "src/services/outbox.ts", "src/services/job-retry.ts", "src/workers/suspension.ts", "src/providers/panels/modules.ts",
  "../web/src/features/PanelMonitor.tsx"])("keeps %s provider independent", file => {
  const source = readFileSync(new URL("../../" + file, import.meta.url), "utf8");
  expect(source.match(/3x-?ui|xui|swgpanel|remnawave/gi)).toBeNull();
});
