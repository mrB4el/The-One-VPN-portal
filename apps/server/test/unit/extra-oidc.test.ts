import { describe, it, expect } from "vitest";
import { loadConfig } from "../../src/config.js";

const BASE_ENV: NodeJS.ProcessEnv = {
  DATABASE_URL: "postgresql://test.invalid/db",
  OIDC_ISSUER_URL: "https://staff.example.org",
  OIDC_CLIENT_ID: "staff",
};

const withProviders = (json: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv =>
  ({ ...BASE_ENV, ...extra, OIDC_EXTRA_PROVIDERS: json });

const entry = (props: Record<string, unknown>) =>
  JSON.stringify([
    { id: "partner", issuer: "https://partner.example.org", clientId: "partner-client", ...props },
  ]);

describe("OIDC_EXTRA_PROVIDERS — valid entries throw nothing", () => {
  it("accepts unset and empty arrays", () => {
    expect(() => loadConfig({ ...BASE_ENV })).not.toThrow();
    expect(() => loadConfig(withProviders("[]"))).not.toThrow();
  });

  it("accepts a minimal entry (id, issuer, clientId)", () => {
    expect(() => loadConfig(withProviders(entry({})))).not.toThrow();
  });

  it("accepts optional allowedGroups, roleMap and clientSecretRef", () => {
    const json = entry({
      allowedGroups: "alpha,beta",
      roleMap: "alpha:USER",
      clientSecretRef: "OIDC_SECRET_PARTNER",
    });
    expect(() => loadConfig(withProviders(json, { OIDC_SECRET_PARTNER: "***" }))).not.toThrow();
  });

  it("accepts multiple distinct entries", () => {
    const json = JSON.stringify([
      { id: "partner", issuer: "https://partner.example.org", clientId: "partner-client" },
      { id: "vendor", issuer: "https://vendor.example.org", clientId: "vendor-client", allowedGroups: "staff" },
    ]);
    expect(() => loadConfig(withProviders(json))).not.toThrow();
  });
});

describe("OIDC_EXTRA_PROVIDERS — malformed and unknown shapes throw", () => {
  it("throws on malformed JSON", () => {
    expect(() => loadConfig(withProviders('[{"id":'))).toThrow();
    expect(() => loadConfig(withProviders("partner"))).toThrow();
  });

  it("throws on an entry with unknown fields", () => {
    expect(() => loadConfig(withProviders(entry({ scopes: "openid" })))).toThrow();
    expect(() => loadConfig(withProviders(entry({ clientSecret: "sneaky-inline-value" })))).toThrow();
  });
});

describe("OIDC_EXTRA_PROVIDERS — identity collisions throw", () => {
  it("throws on duplicate provider id", () => {
    const json = JSON.stringify([
      { id: "partner", issuer: "https://partner.example.org", clientId: "one" },
      { id: "partner", issuer: "https://other.example.org", clientId: "two" },
    ]);
    expect(() => loadConfig(withProviders(json))).toThrow();
  });

  it("throws on duplicate issuer under different ids", () => {
    const json = JSON.stringify([
      { id: "partner", issuer: "https://partner.example.org", clientId: "one" },
      { id: "vendor", issuer: "https://partner.example.org", clientId: "two" },
    ]);
    expect(() => loadConfig(withProviders(json))).toThrow();
  });

  it("throws on the reserved default id", () => {
    expect(() => loadConfig(withProviders(entry({ id: "default" })))).toThrow();
  });

  it("throws on ids containing path segments", () => {
    expect(() => loadConfig(withProviders(entry({ id: "partner/evil" })))).toThrow();
    expect(() => loadConfig(withProviders(entry({ id: "../admin" })))).toThrow();
  });
});

describe("OIDC_EXTRA_PROVIDERS — issuer security", () => {
  it("throws on insecure (non-HTTPS) issuers", () => {
    expect(() => loadConfig(withProviders(entry({ issuer: "http://partner.example.org" })))).toThrow();
    expect(() => loadConfig(withProviders(entry({ issuer: "not-a-url" })))).toThrow();
  });
});

describe("OIDC_EXTRA_PROVIDERS — secret refs", () => {
  it("throws when the referenced env name is not present", () => {
    const json = entry({ clientSecretRef: "OIDC_SECRET_PARTNER" });
    expect(() => loadConfig(withProviders(json))).toThrow(); // env lacks OIDC_SECRET_PARTNER
    expect(() => loadConfig(withProviders(json, { OIDC_SECRET_PARTNER: "***" }))).not.toThrow();
  });

  it("throws on invalid ref names (only OIDC_SECRET_[A-Z0-9_]+ allowed)", () => {
    for (const ref of ["SECRET_PARTNER", "oidc_secret_partner", "OIDC_SECRET_PARTNER-1", "OIDC_SECRET_", "hunter2"]) {
      expect(() => loadConfig(withProviders(entry({ clientSecretRef: ref }), { [ref]: "whatever" }))).toThrow();
    }
  });

  it("throws on inline secret values instead of refs", () => {
    expect(() => loadConfig(withProviders(entry({ clientSecretRef: "s3cret-inline-value" })))).toThrow();
    expect(() => loadConfig(withProviders(entry({ clientSecretRef: "https://vault.example.org/token" })))).toThrow();
  });
});
