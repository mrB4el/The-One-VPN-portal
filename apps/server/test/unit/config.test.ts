import { describe, it, expect } from "vitest";
import { loadConfig, parseCsvList, parseRoleMap, cookieSecure } from "../../src/config.js";

const MIN_ENV: NodeJS.ProcessEnv = {
  DATABASE_URL: "postgresql://user:***@localhost/db",
  OIDC_ISSUER_URL: "https://idp.example.test",
  OIDC_CLIENT_ID: "portal-client",
};

describe("loadConfig — env parsing with UPPER_SNAKE => camelCase mapping", () => {
  it("applies defaults and exposes camelCase fields", () => {
    const cfg = loadConfig({ ...MIN_ENV });
    expect(cfg.port).toBe(8080);
    expect(cfg.host).toBe("0.0.0.0");
    expect(cfg.cookieName).toBe("portal_session");
    expect(cfg.oidcClientSecret).toBe("");
    expect(cfg.nodeEnv).toBe("development");
    expect(cfg.databaseUrl).toBe(MIN_ENV.DATABASE_URL);
    expect(cfg.oidcGroupsClaim).toBe("groups");
    expect(cfg.vpnAllowedGroups).toBe("");
    expect(cfg.oidcAllowInsecure).toBeUndefined();
  });

  it("rejects missing required variables and names them", () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ ...MIN_ENV, OIDC_CLIENT_ID: "" })).toThrow(/OIDC_CLIENT_ID/);
    expect(() => loadConfig({ ...MIN_ENV, OIDC_ISSUER_URL: "" })).toThrow(/OIDC_ISSUER_URL/);
  });

  it("starts in local-only mode without an issuer and reserves the admin namespace", () => {
    expect(loadConfig({ DATABASE_URL: "x" }).oidcIssuerUrl).toBe("");
    expect(() => loadConfig({ ...MIN_ENV, OIDC_ISSUER_URL: "urn:portal:local" })).toThrow();
  });

  it("parses COOKIE_SECURE and OIDC_ALLOW_INSECURE into booleans", () => {
    const cfg = loadConfig({
      ...MIN_ENV,
      COOKIE_SECURE: "true",
      OIDC_ALLOW_INSECURE: "false",
    });
    expect(cfg.cookieSecure).toBe(true);
    expect(cfg.oidcAllowInsecure).toBe(false);
  });

  it("rejects garbage numeric values", () => {
    expect(() => loadConfig({ ...MIN_ENV, PORT: "not-a-number" })).toThrow(/PORT/);
  });
});

describe("cookieSecure — secure by default only in production", () => {
  it("follows nodeEnv unless explicitly overridden", () => {
    const base = loadConfig({ ...MIN_ENV });
    expect(cookieSecure(base)).toBe(false); // development
    expect(cookieSecure({ ...base, nodeEnv: "production" })).toBe(true);
    expect(cookieSecure({ ...base, nodeEnv: "production", cookieSecure: false })).toBe(false);
  });
});

describe("parseCsvList", () => {
  it("splits, trims and drops empties", () => {
    expect(parseCsvList("a, b ,, c")).toEqual(["a", "b", "c"]);
    expect(parseCsvList("")).toEqual([]);
    expect(parseCsvList("   ")).toEqual([]);
  });
});

describe("parseRoleMap", () => {
  it("maps group:role pairs, uppercasing roles", () => {
    expect(parseRoleMap("admins:ADMIN, ops:operator, users:user")).toEqual({
      admins: "ADMIN",
      ops: "OPERATOR",
      users: "USER",
    });
  });

  it("skips malformed entries and unknown roles", () => {
    expect(parseRoleMap("novalue, :ADMIN, x:BOSS")).toEqual({});
  });
});

it("pins XUI secrets to a unique profile and rejects ambiguous profiles without logging values", () => {
  const p = {
    id: "lab",
    guid: crypto.randomUUID(),
    base: "https://panel.invalid",
    subBase: "https://sub.invalid/links/",
  };
  const env = {
    ...MIN_ENV,
    SUBSCRIPTION_KEY_HEX: "a".repeat(64),
    XUI_LAB_KEY: "b".repeat(64),
    XUI_LAB_TOKEN: "test-token",
    XUI_PROFILES: JSON.stringify([p]),
  };
  expect(loadConfig(env).xuiProfiles?.map((x) => x.id)).toEqual(["lab"]);
  const pending = { ...env, XUI_LAB_TOKEN: "", XUI_PROFILES: JSON.stringify([{...p, managedToken:true}]) };
  expect(loadConfig(pending).xuiProfiles).toEqual([]);
  expect(loadConfig(pending).xuiTargets?.map(target => target.id)).toEqual(["lab"]);
  expect(() => loadConfig({...pending, XUI_LAB_TOKEN:env.XUI_LAB_TOKEN})).toThrow(/XUI_PROFILES/);
  for (const change of [
    { XUI_LAB_KEY: env.SUBSCRIPTION_KEY_HEX },
    { XUI_LAB_TOKEN: "" },
    { XUI_PROFILES: JSON.stringify([p, p]) },
    {
      XUI_PROFILES: JSON.stringify([
        { ...p, subBase: "http://sub.invalid/links/" },
      ]),
    },
  ]) {
    expect(() => loadConfig({ ...env, ...change })).toThrow(
      /^Invalid XUI_PROFILES or credentials$/,
    );
  }
});