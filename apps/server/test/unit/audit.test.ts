import { describe, it, expect } from "vitest";
import { redactMetadata } from "../../src/services/audit.js";

describe("redactMetadata — secrets never reach the audit log (§18)", () => {
  it("redacts known secret-looking keys at the top level", () => {
    const input = {
      subscriptionUrl: "https://vpn.example.test/sub/bearer-secret",
      subscriptionCiphertext: "cipher-blob",
      clientSecret: "s3cr3t",
      token: "***",
      accessToken: "at",
      password: "p",
      apiKey: "k",
      privateKey: "pk",
      credential: "c",
    };
    const out = redactMetadata(input) as Record<string, string>;
    for (const key of Object.keys(input)) {
      expect(out[key]).toBe("[redacted]");
    }
  });

  it("redacts secrets nested in objects and arrays", () => {
    const input = {
      user: { name: "Ivan", subscriptionUrl: "https://x.test/y" },
      jobs: [{ token: "t" }, { note: "ok" }],
    };
    const out = redactMetadata(input) as {
      user: { name: string; subscriptionUrl: string };
      jobs: Array<{ token?: string; note?: string }>;
    };
    expect(out.user.name).toBe("Ivan");
    expect(out.user.subscriptionUrl).toBe("[redacted]");
    expect(out.jobs[0].token).toBe("[redacted]");
    expect(out.jobs[1].note).toBe("ok");
  });

  it("passes through plain values untouched", () => {
    expect(redactMetadata("plain")).toBe("plain");
    expect(redactMetadata(42)).toBe(42);
    expect(redactMetadata(null)).toBe(null);
    expect(redactMetadata(true)).toBe(true);
  });

  it("truncates very deep structures", () => {
    const input = {
      l1: { l2: { l3: { l4: { l5: { l6: { l7: { l8: "deep" } } } } } } },
    };
    const out = redactMetadata(input) as {
      l1: { l2: { l3: { l4: { l5: { l6: { l7: unknown } } } } } } };
    expect(out.l1.l2.l3.l4.l5.l6.l7).toBe("[truncated]");
  });
});