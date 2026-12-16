import { describe, expect, it } from "vitest";
import pino from "pino";
import { createLogger } from "../../src/logger.js";
import type { PrismaClient } from "@prisma/client";
import { buildApp, type AppDeps } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";
import type { OidcService } from "../../src/auth/flow.js";

/**
 * SEC-014: stable machine-readable HTTP error contract (§17).
 *
 * Every error response — parse failures, oversized payloads, rate limits
 * and internal crashes — must serialise as:
 *
 *   { error: { code, message, retryable, requestId } }
 *
 * with code in {INVALID_REQUEST, PAYLOAD_TOO_LARGE, RATE_LIMITED, INTERNAL},
 * and internals (stack traces, connection strings, secret material) never
 * leaking into the body.
 *
 * Real buildApp + Fastify inject; dummy deps only — no DB, no network.
 */

const SECRET =
  "postgres://super-secret-user:s3cr3t-pass@db.internal:5432/portal";

function dummyConfig(overrides: Record<string, string> = {}) {
  return loadConfig({
    DATABASE_URL: "postgres://dummy-database-url",
    OIDC_ISSUER_URL: "https://idp.example.test",
    OIDC_CLIENT_ID: "test-client",
    LOG_LEVEL: "silent",
    RATE_LIMIT_GLOBAL_MAX: "1000000",
    ...overrides,
  });
}

function dummyDeps(cfg: ReturnType<typeof loadConfig>): AppDeps {
  return {
    config: cfg,
    db: {} as PrismaClient, // never touched: no route under test hits the DB
    logger: pino({ level: "silent" }),
    oidc: {} as OidcService,
  };
}

async function buildWithRoutes(cfg: ReturnType<typeof loadConfig>) {
  const app = await buildApp(dummyDeps(cfg));
  // Test-only routes, registered before the app is first served (inject).
  app.get("/__test/echo", async () => ({ ok: true }));
  app.post("/__test/json", async (req) => req.body);
  app.post("/__test/boom", async () => {
    // Arbitrary error carrying secret internals and an explicit statusCode.
    throw Object.assign(new Error(`db exploded: ${SECRET}`), {
      statusCode: 500,
    });
  });
  return app;
}

function expectStableErrorShape(body: Record<string, unknown>) {
  const err = body.error as Record<string, unknown>;
  expect(err).toBeDefined();
  expect(typeof err.code).toBe("string");
  expect(typeof err.message).toBe("string");
  expect(typeof err.retryable).toBe("boolean");
  expect(typeof err.requestId).toBe("string");
  expect((err.requestId as string).length).toBeGreaterThan(0);
  expect(body).not.toHaveProperty("statusCode");
  expect(body).not.toHaveProperty("code"); // top-level fastify-style leak
}

it("logs only the route template, not callback parameters or unknown paths", async () => {
  const lines: string[] = [];
  const logger = createLogger("info", { write(line: string) { lines.push(line); } });
  const app = await buildApp({ ...dummyDeps(dummyConfig()), logger });
  try {
    await app.inject("/auth/callback?code=HIDDEN_CODE&state=HIDDEN_STATE");
    await app.inject("/private/HIDDEN_PATH");
    expect(lines.join("")).toContain("/auth/callback");
    expect(lines.join("")).not.toContain("HIDDEN_");
  } finally { await app.close(); }
});

describe("SEC-014 stable HTTP error contract", () => {
  describe("malformed JSON -> 400 INVALID_REQUEST", () => {
    it("returns 400 INVALID_REQUEST with requestId, not a raw parse error", async () => {
      const app = await buildWithRoutes(dummyConfig());
      const res = await app.inject({
        method: "POST",
        url: "/__test/json",
        headers: { "content-type": "application/json" },
        payload: "{not-valid-json",
      });
      expect(res.statusCode).toBe(400);
      expectStableErrorShape(res.json());
      expect(res.json().error.code).toBe("INVALID_REQUEST");
      expect(res.json().error.message).not.toContain("FST_ERR");
      await app.close();
    });
  });

  describe("oversized payload -> 413 PAYLOAD_TOO_LARGE", () => {
    it("returns 413 PAYLOAD_TOO_LARGE when the body exceeds the limit", async () => {
      const cfg = dummyConfig({ BODY_LIMIT_BYTES: "256" });
      const app = await buildWithRoutes(cfg);
      const big = `{"pad":"${"x".repeat(1024)}"}`;
      const res = await app.inject({
        method: "POST",
        url: "/__test/json",
        headers: { "content-type": "application/json" },
        payload: big,
      });
      expect(res.statusCode).toBe(413);
      expectStableErrorShape(res.json());
      expect(res.json().error.code).toBe("PAYLOAD_TOO_LARGE");
      await app.close();
    });
  });

  describe("rate limit -> 429 RATE_LIMITED (global max 1)", () => {
    it("second request within the window is 429 RATE_LIMITED with requestId", async () => {
      const cfg = dummyConfig({ RATE_LIMIT_GLOBAL_MAX: "1" });
      const app = await buildWithRoutes(cfg);

      const first = await app.inject({ method: "GET", url: "/__test/echo" });
      expect(first.statusCode).toBe(200);

      const second = await app.inject({ method: "GET", url: "/__test/echo" });
      expect(second.statusCode).toBe(429);
      expectStableErrorShape(second.json());
      expect(second.json().error.code).toBe("RATE_LIMITED");
      await app.close();
    });
  });

  describe("internal crash -> generic 500 INTERNAL, no secret leak", () => {
    it("route throwing an arbitrary error with statusCode 500 returns generic INTERNAL", async () => {
      const app = await buildWithRoutes(dummyConfig());
      const res = await app.inject({ method: "POST", url: "/__test/boom" });
      expect(res.statusCode).toBe(500);
      expectStableErrorShape(res.json());
      expect(res.json().error.code).toBe("INTERNAL");
      // No stack trace, SQL, connection strings or secret material.
      expect(res.body).not.toContain(SECRET);
      expect(res.body).not.toContain("s3cr3t");
      expect(res.body).not.toContain("db.internal");
      expect(res.body).not.toContain("Error");
      expect(res.body).not.toContain("at ");
      await app.close();
    });
  });
});