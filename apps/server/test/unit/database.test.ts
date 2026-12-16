import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../database.js";

const ok = "postgresql://portal_test:" + "FakePass123@127.0.0.1:5432/portal_test";
const env = (u: string) => ({ TEST_DATABASE_URL: u });
const at = (p: number) => ok.replace(":5432", `:${p}`);

describe("testDatabaseUrl", () => {
  it("accepts only a dedicated local test target", () => {
    for (const url of [ok, at(1024), at(65535)]) {
      expect(testDatabaseUrl(env(url))).toBe(url);
    }
  });
  it("never falls back to DATABASE_URL", () => {
    expect(() => testDatabaseUrl({ DATABASE_URL: ok })).toThrow(/TEST_DATABASE_URL/);
  });
  it("rejects unsafe targets without disclosing credentials", () => {
    for (const url of [ok + "?schema=public", ok + "/extra", at(1023), at(65536),
      ok.replace("127.0.0.1", "db.example.com"), ok.replace("/portal_test:", "/portal_x:"),
      ok.replace("FakePass123", "a!b"), ok.replace(/portal_test$/, "portal")]) {
      expect(() => testDatabaseUrl(env(url))).toThrow(/^Invalid TEST_DATABASE_URL$/);
    }
  });
  it("rejects the application database even with another role or loopback alias", () => {
    for (const url of [ok, ok.replace("portal_test:", "portal:"), ok.replace("127.0.0.1:5432", "localhost")]) {
      expect(() => testDatabaseUrl({ ...env(ok), DATABASE_URL: url })).toThrow();
    }
  });
});
