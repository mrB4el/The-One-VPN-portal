import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import pino from "pino";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";
import { encodeFlow, type OidcFlow, type OidcService } from "../../src/auth/flow.js";
import { createSession } from "../../src/services/session.js";
import type { ClaimsView } from "../../src/types.js";

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://***@127.0.0.1:5432/portal?schema=public";
const ISSUER = "https://idp.example.test";

let db: PrismaClient;
let app: FastifyInstance;
let cfg: ReturnType<typeof loadConfig>;

/**
 * In-process HTTP-level test: the OIDC layer is replaced by a deterministic
 * fake (no network, no signing), while routing, guards, sessions, policy
 * evaluation and persistence run for real against the dev database.
 */
function fakeOidc(): OidcService {
  const flow: OidcFlow = {
    state: "state-http-test",
    nonce: "nonce-http-test",
    codeVerifier: "verifier-http-test",
    authorizationUrl: `${ISSUER}/authorize?client_id=portal-client`,
    redirectUri: "http://localhost:8080/auth/callback",
    createdAt: Date.now(),
  };

  return {
    async beginLogin() {
      return { authorizationUrl: flow.authorizationUrl, flow };
    },
    async completeLogin(_flow: OidcFlow, params: Record<string, string>) {
      const code = params.code ?? "";
      const base: ClaimsView = {
        issuer: ISSUER,
        subject: "",
        displayName: "",
        email: undefined,
        groups: [],
        active: true,
      };
      if (code === "allow-1") {
        return {
          ...base,
          subject: "sub-http-allow",
          displayName: "HTTP Allow User",
          email: "allow@example.test",
          groups: ["vpn-users", "devs"],
        };
      }
      if (code === "deny-1") {
        return {
          ...base,
          subject: "sub-http-deny",
          displayName: "HTTP Deny User",
          email: "deny@example.test",
          groups: ["devs"],
        };
      }
      if (code === "inactive-1") {
        return {
          ...base,
          subject: "sub-http-inactive",
          displayName: "HTTP Inactive User",
          email: "inactive@example.test",
          groups: ["vpn-users"],
          active: false,
        };
      }
      throw new Error(`fake IdP: unknown authorization code ${code}`);
    },
  };
}

function cookieMap(
  headers: Record<string, string | string[] | undefined>,
): Map<string, string> {
  const raw = headers["set-cookie"];
  const list = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];
  const map = new Map<string, string>();
  for (const entry of list) {
    const match = /^([^=]+)=([^;]*)/.exec(entry);
    if (match !== null) map.set(match[1], match[2]);
  }
  return map;
}

async function seedUser(
  subject: string,
  role: "USER" | "OPERATOR" | "ADMIN",
): Promise<{ userId: number; sessionId: string }> {
  const user = await db.user.create({
    data: {
      issuer: ISSUER,
      subject,
      displayName: `Seeded ${subject}`,
      role,
      status: "ACTIVE",
    },
  });
  const session = await createSession(db, user.id, cfg.sessionTtlSeconds);
  return { userId: user.id, sessionId: session.id };
}

beforeAll(async () => {
  db = new PrismaClient({ datasourceUrl: DATABASE_URL });
  await db.$connect();
  cfg = loadConfig({
    DATABASE_URL,
    OIDC_ISSUER_URL: ISSUER,
    OIDC_CLIENT_ID: "portal-client",
    OIDC_CLIENT_SECRET: "",
    VPN_ALLOWED_GROUPS: "vpn-users",
    SESSION_TTL_SECONDS: "3600",
    RATE_LIMIT_GLOBAL_MAX: "1000000",
    RATE_LIMIT_STRICT_MAX: "1000000",
    LOG_LEVEL: "silent",
  });
  app = await buildApp({
    config: cfg,
    db,
    logger: pino({ level: "silent" }),
    oidc: fakeOidc(),
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await db.$disconnect();
});

describe("health & session guards", () => {
  it("GET /healthz reports ok", async () => {
    const res = await app.inject({ method: "GET", url: "/healthz" });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("ok");
  });

  it("GET /api/me without a session is 401 SESSION_REQUIRED", async () => {
    const res = await app.inject({ method: "GET", url: "/api/me" });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("SESSION_REQUIRED");
  });

  it("GET /api/me with an unknown session is 401 SESSION_EXPIRED", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/me",
      headers: { cookie: `${cfg.cookieName}=00000000-0000-0000-0000-000000000000` },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("SESSION_EXPIRED");
  });

  it("GET /api/me never accepts an arbitrary userId (400)", async () => {
    const seeded = await seedUser("sub-http-guard", "USER");
    const res = await app.inject({
      method: "GET",
      url: "/api/me?userId=42",
      headers: { cookie: `${cfg.cookieName}=${seeded.sessionId}` },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("INVALID_REQUEST");
  });
});

describe("OIDC login flow (fake IdP)", () => {
  it("GET /auth/login redirects to the IdP and stores the flow cookie", async () => {
    const res = await app.inject({ method: "GET", url: "/auth/login" });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toContain(`${ISSUER}/authorize`);
    const cookies = cookieMap(res.headers as Record<string, string | string[] | undefined>);
    expect(cookies.size).toBeGreaterThanOrEqual(1);
  });

  it("GET /auth/callback without the flow cookie is 403 AUTH_FAILED", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/auth/callback?code=allow-1&state=state-http-test",
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("AUTH_FAILED");
  });

  it("GET /auth/callback with a mismatched state is 403 AUTH_FAILED", async () => {
    const loginRes = await app.inject({ method: "GET", url: "/auth/login" });
    const cookies = cookieMap(loginRes.headers as Record<string, string | string[] | undefined>);
    const [flowName, flowValue] = [...cookies.entries()][0];
    const res = await app.inject({
      method: "GET",
      url: "/auth/callback?code=allow-1&state=WRONG-STATE",
      headers: { cookie: `${flowName}=${flowValue}` },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("AUTH_FAILED");
  });

  it("a successful login creates the user, groups and a session", async () => {
    const loginRes = await app.inject({ method: "GET", url: "/auth/login" });
    const cookies = cookieMap(loginRes.headers as Record<string, string | string[] | undefined>);
    const [flowName, flowValue] = [...cookies.entries()][0];

    const res = await app.inject({
      method: "GET",
      url: "/auth/callback?code=allow-1&state=state-http-test",
      headers: { cookie: `${flowName}=${flowValue}` },
    });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("/me");

    const sessionCookie = cookieMap(res.headers as Record<string, string | string[] | undefined>).get(cfg.cookieName);
    expect(sessionCookie).toBeDefined();

    const user = await db.user.findUnique({
      where: { issuer_subject: { issuer: ISSUER, subject: "sub-http-allow" } },
    });
    expect(user).not.toBeNull();
    const groupCount = await db.userGroup.count({ where: { userId: user?.id ?? -1 } });
    expect(groupCount).toBe(2);

    // The session works and exposes the CSRF token.
    const me = await app.inject({
      method: "GET",
      url: "/api/me",
      headers: { cookie: `${cfg.cookieName}=${sessionCookie}` },
    });
    expect(me.statusCode).toBe(200);
    expect(typeof me.json().csrfToken).toBe("string");

    // Access decision: member of an allowed group.
    const access = await app.inject({
      method: "GET",
      url: "/api/me/access",
      headers: { cookie: `${cfg.cookieName}=${sessionCookie}` },
    });
    expect(access.statusCode).toBe(200);
    expect(access.json().allowed).toBe(true);
    expect(access.json().matchedGroup).toBe("vpn-users");
  });

  it("a login without an allowed group is 403 NO_VPN_GROUP", async () => {
    const loginRes = await app.inject({ method: "GET", url: "/auth/login" });
    const cookies = cookieMap(loginRes.headers as Record<string, string | string[] | undefined>);
    const [flowName, flowValue] = [...cookies.entries()][0];

    const res = await app.inject({
      method: "GET",
      url: "/auth/callback?code=deny-1&state=state-http-test",
      headers: { cookie: `${flowName}=${flowValue}` },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("NO_VPN_GROUP");
  });

  it("a login for an inactive identity is 403 IDENTITY_INACTIVE", async () => {
    const loginRes = await app.inject({ method: "GET", url: "/auth/login" });
    const cookies = cookieMap(loginRes.headers as Record<string, string | string[] | undefined>);
    const [flowName, flowValue] = [...cookies.entries()][0];

    const res = await app.inject({
      method: "GET",
      url: "/auth/callback?code=inactive-1&state=state-http-test",
      headers: { cookie: `${flowName}=${flowValue}` },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("IDENTITY_INACTIVE");
  });
});

describe("admin API (RBAC §5, §16)", () => {
  it("admin endpoints reject anonymous and non-admin sessions", async () => {
    const anon = await app.inject({ method: "GET", url: "/api/admin/users" });
    expect(anon.statusCode).toBe(401);
    expect(anon.json().error.code).toBe("SESSION_REQUIRED");

    const user = await seedUser("sub-http-admin-guest", "USER");
    const guest = await app.inject({
      method: "GET",
      url: "/api/admin/users",
      headers: { cookie: `${cfg.cookieName}=${user.sessionId}` },
    });
    expect(guest.statusCode).toBe(403);
    expect(guest.json().error.code).toBe("FORBIDDEN");

    const admin = await seedUser("sub-http-admin", "ADMIN");
    const ok = await app.inject({
      method: "GET",
      url: "/api/admin/users",
      headers: { cookie: `${cfg.cookieName}=${admin.sessionId}` },
    });
    expect(ok.statusCode).toBe(200);
  });

  it("blocking requires a CSRF token and takes effect immediately", async () => {
    const admin = await seedUser("sub-http-admin-blocker", "ADMIN");

    // Login the target user through the fake IdP.
    const loginRes = await app.inject({ method: "GET", url: "/auth/login" });
    const cookies = cookieMap(loginRes.headers as Record<string, string | string[] | undefined>);
    const [flowName, flowValue] = [...cookies.entries()][0];
    const cbRes = await app.inject({
      method: "GET",
      url: "/auth/callback?code=allow-1&state=state-http-test",
      headers: { cookie: `${flowName}=${flowValue}` },
    });
    const targetSession = cookieMap(cbRes.headers as Record<string, string | string[] | undefined>).get(cfg.cookieName);
    expect(targetSession).toBeDefined();

    const target = await db.user.findUnique({
      where: { issuer_subject: { issuer: ISSUER, subject: "sub-http-allow" } },
    });
    expect(target).not.toBeNull();

    const adminMe = await app.inject({
      method: "GET",
      url: "/api/me",
      headers: { cookie: `${cfg.cookieName}=${admin.sessionId}` },
    });
    const csrf = adminMe.json().csrfToken as string;

    const noCsrf = await app.inject({
      method: "POST",
      url: `/api/admin/users/${target?.id}/block`,
      headers: { cookie: `${cfg.cookieName}=${admin.sessionId}` },
    });
    expect(noCsrf.statusCode).toBe(403);
    expect(noCsrf.json().error.code).toBe("CSRF_FAILED");

    const blocked = await app.inject({
      method: "POST",
      url: `/api/admin/users/${target?.id}/block`,
      headers: {
        cookie: `${cfg.cookieName}=${admin.sessionId}`,
        "x-csrf-token": csrf,
      },
    });
    expect(blocked.statusCode).toBe(200);

    const reloaded = await db.user.findUnique({ where: { id: target?.id ?? -1 } });
    expect(reloaded?.adminBlocked).toBe(true);

    // §27 at the API level: the blocked user's access is refused.
    const access = await app.inject({
      method: "GET",
      url: "/api/me/access",
      headers: { cookie: `${cfg.cookieName}=${targetSession}` },
    });
    expect(access.statusCode).toBe(200);
    expect(access.json().allowed).toBe(false);
    expect(access.json().reason).toBe("LOCALLY_BLOCKED");

    const unblocked = await app.inject({
      method: "POST",
      url: `/api/admin/users/${target?.id}/unblock`,
      headers: {
        cookie: `${cfg.cookieName}=${admin.sessionId}`,
        "x-csrf-token": csrf,
      },
    });
    expect(unblocked.statusCode).toBe(200);

    const accessAfter = await app.inject({
      method: "GET",
      url: "/api/me/access",
      headers: { cookie: `${cfg.cookieName}=${targetSession}` },
    });
    expect(accessAfter.json().allowed).toBe(true);
  });

  it("POST /api/admin/reconcile is an honest 501 until the worker lands", async () => {
    const admin = await seedUser("sub-http-admin-reconcile", "ADMIN");
    const adminMe = await app.inject({
      method: "GET",
      url: "/api/me",
      headers: { cookie: `${cfg.cookieName}=${admin.sessionId}` },
    });
    const csrf = adminMe.json().csrfToken as string;

    const res = await app.inject({
      method: "POST",
      url: "/api/admin/reconcile",
      headers: {
        cookie: `${cfg.cookieName}=${admin.sessionId}`,
        "x-csrf-token": csrf,
      },
    });
    expect(res.statusCode).toBe(501);
    expect(res.json().error.code).toBe("NOT_IMPLEMENTED");
  });
});

describe("logout", () => {
  it("requires CSRF, then destroys the session", async () => {
    const seeded = await seedUser("sub-http-logout", "USER");
    const me = await app.inject({
      method: "GET",
      url: "/api/me",
      headers: { cookie: `${cfg.cookieName}=${seeded.sessionId}` },
    });
    const csrf = me.json().csrfToken as string;

    const wrongCsrf = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: {
        cookie: `${cfg.cookieName}=${seeded.sessionId}`,
        "x-csrf-token": "wrong-token",
      },
    });
    expect(wrongCsrf.statusCode).toBe(403);
    expect(wrongCsrf.json().error.code).toBe("CSRF_FAILED");

    const ok = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: {
        cookie: `${cfg.cookieName}=${seeded.sessionId}`,
        "x-csrf-token": csrf,
      },
    });
    expect(ok.statusCode).toBe(204);

    const after = await app.inject({
      method: "GET",
      url: "/api/me",
      headers: { cookie: `${cfg.cookieName}=${seeded.sessionId}` },
    });
    expect(after.statusCode).toBe(401);
    expect(after.json().error.code).toBe("SESSION_EXPIRED");
  });
});