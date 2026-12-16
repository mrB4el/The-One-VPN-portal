import { describe, it, expect, vi } from "vitest";
import { createRegistry } from "../../src/providers/registry.js";

describe("createRegistry", () => {
  it("keeps two same-kind string ids isolated and lookup stable", () => {
    const entries = [
      { id: "a", kind: "generic" },
      { id: "b", kind: "generic" },
    ] as const;
    const factories = new Map<string, (id: string) => string>([
      ["generic", (id) => `${id}-instance`],
    ]);

    const reg = createRegistry(entries, factories);

    expect(reg.get("a")).toBe("a-instance");
    expect(reg.get("b")).toBe("b-instance");
    expect(reg.get("a")).toBe(reg.get("a"));
  });

  it("supports numeric ids", () => {
    const entries = [
      { id: 1, kind: "panel" },
      { id: 2, kind: "panel" },
    ] as const;
    const factories = new Map<string, (id: number) => number>([
      ["panel", (id) => id * 10],
    ]);

    const reg = createRegistry(entries, factories);

    expect(reg.get(1)).toBe(10);
    expect(reg.get(2)).toBe(20);
  });

  it("throws on unknown id lookup", () => {
    const reg = createRegistry<string, string>(
      [{ id: "x", kind: "k" }],
      new Map<string, (id: string) => string>([["k", (id) => id]]),
    );

    expect(() => reg.get("missing")).toThrow();
  });

  it("throws for an unknown kind before running any factory", () => {
    const spy = vi.fn((id: string) => id);
    const factories = new Map<string, (id: string) => string>([
      ["known", spy],
    ]);

    expect(() =>
      createRegistry([{ id: "b", kind: "known" }, { id: "a", kind: "unknown" }], factories),
    ).toThrow();
    expect(spy).not.toHaveBeenCalled();
  });

  it("throws for a duplicate id before running any factory", () => {
    const spy = vi.fn((id: string) => id);
    const factories = new Map<string, (id: string) => string>([
      ["known", spy],
    ]);

    expect(() =>
      createRegistry(
        [
          { id: "a", kind: "known" },
          { id: "a", kind: "known" },
        ],
        factories,
      ),
    ).toThrow();
    expect(spy).not.toHaveBeenCalled();
  });
  it("keeps panel capabilities instance-specific and refuses unsupported actions", async () => {
    const { createPanelRegistry } = await import("../../src/providers/panels/registry.js");
    const suspend = vi.fn(async () => ({ status: "pending" as const }));
    const panels = createPanelRegistry([{id:1,kind:"test"},{id:2,kind:"test"}],
      new Map([["test", (id: number) => id === 1 ? {suspend} : {}]]));
    const request = {externalId:"user",idempotencyKey:"operation",version:1};
    await expect(panels.suspend(2,request)).rejects.toMatchObject({code:"BACKEND_UNSUPPORTED"});
    expect(suspend).not.toHaveBeenCalled();
    await expect(panels.suspend(1,request)).resolves.toEqual({status:"pending"});
    suspend.mockRejectedValueOnce(new Error("offline"));
    await expect(panels.suspend(1,request)).rejects.toThrow("offline");
  });
});

it("isolates OIDC clients and rejects an ambiguous issuer", async () => {
  const {createOidcRegistry} = await import("../../src/providers/oidc/registry.js");
  const {loadConfig} = await import("../../src/config.js");
  const {default: pino} = await import("pino");
  const cfg = loadConfig({DATABASE_URL:"postgresql://test.invalid/db",OIDC_CLIENT_ID:"test",OIDC_ISSUER_URL:"https://first.invalid"});
  const first = {id:"staff",kind:"generic",config:cfg};
  const second = {...first,id:"office",config:{...cfg,oidcIssuerUrl:"https://second.invalid"}};
  const logger = pino({level:"silent"});
  const registry = createOidcRegistry([first,second],logger);
  expect(registry.get("staff")).not.toBe(registry.get("office"));
  expect(registry.get("staff")).toBe(registry.get("staff"));
  expect(() => createOidcRegistry([first,{...first,id:"other"}],logger)).toThrow();
});
