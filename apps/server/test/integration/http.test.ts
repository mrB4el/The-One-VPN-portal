import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { encryptVlessUrl, storeVlessSubscription } from "../../src/providers/panels/3xui/subscription.js";
import { PrismaClient } from "@prisma/client";
import pino from "pino";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";
import { type OidcFlow, type OidcService } from "../../src/auth/flow.js";
import { policyRevision } from "../../src/services/policy.js";
import { createSession } from "../../src/services/session.js";
import { vlessIdentity } from "../../src/providers/panels/xui-identity.js";
import type { ClaimsView } from "../../src/types.js";

import { testDatabaseUrl } from "../database.js";

const DATABASE_URL = testDatabaseUrl(process.env);
const ISSUER = "https://idp.example.test";

let db: PrismaClient;
let app: FastifyInstance;
let cfg: ReturnType<typeof loadConfig>;

/**
 * In-process HTTP-level test: the OIDC layer is replaced by a deterministic
 * fake (no network, no signing), while routing, guards, sessions, policy
 * evaluation and persistence run for real against the dev database.
 */
/** Every flow handed out by the fake, in order (for SEC-013 assertions). */
const issuedFlows: OidcFlow[] = [];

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
      issuedFlows.push(flow);
      return { authorizationUrl: flow.authorizationUrl, flow };
    },
    async completeLogin(_flow: import("../../src/auth/flow.js").CallbackFlow, params: Record<string, string>) {
      const code = params.code ?? "";
      const base: ClaimsView = {
        issuer: ISSUER,
        subject: "",
        displayName: "",
        email: undefined,
        groups: [],
        groupsComplete: true,
        active: true,
      };
      if (code === "allow-sec013") {
        return {
          ...base,
          subject: `sub-http-sec013-${crypto.randomUUID()}`,
          displayName: "SEC-013 Allow User",
          email: "sec013@example.test",
          groups: ["vpn-users"],
        };
      }
      if (code === "alternate") return {...base,subject:"alt-sub",displayName:"Alt",groups:["vpn-users"]};
      if (code === "pending") return { ...base, subject: "sub-pending", displayName: "Pending", groups: ["vpn-users"] };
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
      identities: { create: { issuer: ISSUER, subject } },
      role,
      status: "ACTIVE",
      enabledByPolicy: true,
      policyRevision: policyRevision(cfg),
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
    expect(res.json().version).toMatch(/^\d+\.\d+\.\d+/);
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
  it("enriches audit actors and targets with safe user labels", async () => {
    const admin = await seedUser("audit-admin", "ADMIN");
    const target = await seedUser("audit-target", "USER");
    const operator = await seedUser("audit-operator", "OPERATOR");
    await db.user.update({where:{id:operator.userId},data:{displayName:"Operator Test", email:"op@example.test"}});
    await db.auditEvent.create({data:{actorType:"operator",actorId:String(operator.userId),
      targetType:"user",targetId:String(target.userId),action:"test.operator",success:true}});
    await db.user.update({
      where: { id: admin.userId },
      data: { displayName: "Local Administrator", email: null },
    });
    await db.user.update({
      where: { id: target.userId },
      data: { displayName: "Olga Employee", email: "olga@example.test" },
    });
    const event = await db.auditEvent.create({
      data: {
        actorType: "admin",
        actorId: String(admin.userId),
        targetType: "user",
        targetId: String(target.userId),
        action: "test.audit.identity",
        success: true,
      },
    });
    const response = await app.inject({
      method: "GET",
      url: "/api/admin/audit?limit=10",
      headers: { cookie: `${cfg.cookieName}=${admin.sessionId}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().events.find((row: {action:string}) => row.action === "test.operator")).toMatchObject({
      actor: {displayName:"Operator Test",email:"op@example.test",role:"OPERATOR"},
    });
    expect(response.json().events.find((row: {id:number}) => row.id === event.id)).toMatchObject({
      actor: { displayName: "Local Administrator", email: null, role: "ADMIN" },
      target: { displayName: "Olga Employee", email: "olga@example.test", role: "USER" },
    });
  });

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

  it("does not grant access from a foreign issuer with an identically named group", async () => {
    const { userId, sessionId } = await seedUser("sub-http-foreign", "USER");
    const group = await db.group.create({ data: { providerId: "https://foreign.invalid", name: "vpn-users" } });
    await db.userGroup.create({ data: { userId, groupId: group.id } });
    const response = await app.inject({
      method: "GET", url: "/api/me/access", cookies: { [cfg.cookieName]: sessionId },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ allowed: false, matchedGroup: null });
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

    // A second session created BEFORE the block must also be revoked.
    await createSession(db, target!.id, cfg.sessionTtlSeconds);
    expect(await db.session.count({ where: { userId: target!.id } })).toBeGreaterThanOrEqual(2);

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

    // Either issuance wins and block revokes it, or block wins and issuance fails.
    const [blocked] = await Promise.all([
      app.inject({
        method: "POST",
        url: `/api/admin/users/${target?.id}/block`,
        headers: {
          cookie: `${cfg.cookieName}=${admin.sessionId}`,
          "x-csrf-token": csrf,
        },
      }),
      createSession(db, target!.id, cfg.sessionTtlSeconds).catch((err) => {
        expect(err).toMatchObject({ code: "FORBIDDEN", httpStatus: 403 });
      }),
    ]);
    expect(blocked.statusCode).toBe(200);

    const reloaded = await db.user.findUnique({ where: { id: target?.id ?? -1 } });
    expect(reloaded?.adminBlocked).toBe(true);

    // §27 at the API level: blocking revokes every session of the target —
    // the old cookie is refused with 401, not merely marked un-allowed.
    const access = await app.inject({
      method: "GET",
      url: "/api/me/access",
      headers: { cookie: `${cfg.cookieName}=${targetSession}` },
    });
    expect(access.statusCode).toBe(401);

    // The second, pre-block session is gone too: no target sessions remain.
    const remaining = await db.session.count({ where: { userId: target?.id ?? -1 } });
    expect(remaining).toBe(0);

    // The admin's own session is unaffected by blocking a user.
    const adminAfter = await app.inject({
      method: "GET",
      url: "/api/me",
      headers: { cookie: `${cfg.cookieName}=${admin.sessionId}` },
    });
    expect(adminAfter.statusCode).toBe(200);

    const backend = await db.backend.create({ data: {
      kind: "test", name: "sec004", baseUrl: "https://example.invalid", credentialsRef: "test-ref",
    } });
    const userId = target!.id;
    await db.backendUser.create({ data: { userId, backendId: backend.id, desiredStatus: "disabled" } });
    const unblocked = await app.inject({
      method: "POST",
      url: `/api/admin/users/${target?.id}/unblock`,
      headers: {
        cookie: `${cfg.cookieName}=${admin.sessionId}`,
        "x-csrf-token": csrf,
      },
    });
    expect(unblocked.statusCode).toBe(200);
    expect(await db.syncJob.count({ where: { userId, action: "resume" } })).toBe(0);
    expect(unblocked.json()).toMatchObject({ status: "DISABLED", jobsEnqueued: 0 });
    expect(await db.user.findUnique({ where: { id: userId } })).toMatchObject({
      adminBlocked: false, enabledByPolicy: false,
    });
    await expect(createSession(db, userId, 60)).rejects.toMatchObject({ httpStatus: 403 });

    const stale = await app.inject({
      method: "GET", url: "/api/me",
      headers: { cookie: `${cfg.cookieName}=${targetSession}` },
    });
    expect(stale.statusCode).toBe(401);
    // Unblocking does not resurrect the old session.
    const login = await app.inject({ method: "GET", url: "/auth/login" });
    const flow = login.cookies.find(c => c.name === flowName)!;
    const callback = await app.inject({
      method: "GET", url: "/auth/callback?code=allow-1&state=state-http-test",
      cookies: { [flowName!]: flow.value },
    });
    expect(callback.statusCode).toBe(302);
    const freshSession = callback.cookies.find(c => c.name === cfg.cookieName)!;
    const accessAfter = await app.inject({
      method: "GET",
      url: "/api/me/access",
      headers: { cookie: `${cfg.cookieName}=${freshSession.value}` },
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

describe("SEC-005/006 block enqueue & resync idempotency", () => {
  let adminSession: string;
  let csrf: string;
  let userId: number;
  let assignedId: number;
  let unassignedId: number;

  const blockUser = () =>
    app.inject({
      method: "POST",
      url: `/api/admin/users/${userId}/block`,
      headers: { cookie: `${cfg.cookieName}=${adminSession}`, "x-csrf-token": csrf },
    });

  const resync = (key?: string) =>
    app.inject({
      method: "POST",
      url: `/api/admin/users/${userId}/resync`,
      headers: {
        cookie: `${cfg.cookieName}=${adminSession}`,
        "x-csrf-token": csrf,
        ...(key === undefined ? {} : { "idempotency-key": key }),
      },
    });

  beforeAll(async () => {
    const admin = await seedUser("sub-sec005-admin", "ADMIN");
    adminSession = admin.sessionId;
    const me = await app.inject({
      method: "GET",
      url: "/api/me",
      headers: { cookie: `${cfg.cookieName}=${adminSession}` },
    });
    csrf = me.json().csrfToken as string;

    const [a, b] = await Promise.all([
      db.backend.create({ data: { kind: "test", name: "sec005-assigned", baseUrl: "https://a.invalid", credentialsRef: "ref-a" } }),
      db.backend.create({ data: { kind: "test", name: "sec005-unassigned", baseUrl: "https://b.invalid", credentialsRef: "ref-b" } }),
    ]);
    assignedId = a.id;
    unassignedId = b.id;
  });

  beforeEach(async () => {
    userId = (await seedUser(`sec005-${crypto.randomUUID()}`, "USER")).userId;
    await db.backendUser.create({ data: { userId, backendId: assignedId, desiredStatus: "enabled" } });
  });

  it("concurrent blocks enqueue one suspend only for the assigned backend", async () => {
    const [r1, r2] = await Promise.all([blockUser(), blockUser()]);
    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);
    expect(r1.json().jobsEnqueued + r2.json().jobsEnqueued).toBe(1);
    const jobs = await db.syncJob.findMany({ where: { userId } });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ backendId: assignedId, action: "suspend", status: "PENDING" });
    expect(await db.syncJob.count({ where: { userId, backendId: unassignedId } })).toBe(0);
    const row = await db.backendUser.findFirst({ where: { userId, backendId: assignedId } });
    expect(row).toMatchObject({ desiredStatus: "disabled", version: 1, confirmedStatus: null });
    expect(await db.user.findUnique({ where: { id: userId } })).toMatchObject({ adminBlocked: true });
  });

  it("re-blocking after the job is DONE enqueues nothing new", async () => {
    expect((await blockUser()).statusCode).toBe(200);
    await db.syncJob.updateMany({ where: { userId }, data: { status: "DONE" } });
    const r = await blockUser();
    expect(r.statusCode).toBe(200);
    expect(r.json().jobsEnqueued).toBe(0);
    expect(await db.syncJob.count({ where: { userId } })).toBe(1);
  });

  it("a new desired-status transition bumps version and enqueues a distinct job", async () => {
    expect((await blockUser()).statusCode).toBe(200);
    await db.backendUser.updateMany({ where: { userId, backendId: assignedId }, data: { desiredStatus: "enabled", version: 2 } });
    await db.user.update({ where: { id: userId }, data: { adminBlocked: false } });
    const r = await blockUser();
    expect(r.statusCode).toBe(200);
    expect(r.json().jobsEnqueued).toBe(1);
    const row = await db.backendUser.findFirst({ where: { userId, backendId: assignedId } });
    expect(row).toMatchObject({ desiredStatus: "disabled", version: 3 });
    const jobs = await db.syncJob.findMany({ where: { userId }, orderBy: { id: "asc" } });
    expect(jobs).toHaveLength(2);
    expect(jobs[1]!.idempotencyKey).not.toBe(jobs[0]!.idempotencyKey);
    expect(jobs[0]!.status).toBe("SUPERSEDED");
    expect(jobs[1]!.payloadJson).toMatchObject({ version: 3 });
    expect(jobs[1]!.action).toBe("suspend");
  });

  it("rolls back sessions, block and jobs together if audit persistence fails", async () => {
    // Disposable test DB only. Reject the audit insert at the end of the transaction.
    await db.$executeRaw`ALTER TABLE "AuditEvent" ADD CONSTRAINT test_reject_block
      CHECK (action <> 'admin.user.block') NOT VALID`;
    try {
      expect((await blockUser()).statusCode).toBe(500);
      expect(await db.user.findUnique({ where: { id: userId } })).toMatchObject({ adminBlocked: false });
      expect(await db.session.count({ where: { userId } })).toBe(1);
      expect(await db.syncJob.count({ where: { userId } })).toBe(0);
      expect(await db.backendUser.findFirst({ where: { userId } })).toMatchObject({ version: 0, desiredStatus: "enabled" });
    } finally {
      await db.$executeRaw`ALTER TABLE "AuditEvent" DROP CONSTRAINT test_reject_block`;
    }
  });

  it("resync requires a UUID Idempotency-Key and dedupes by it", async () => {
    const missing = await resync();
    expect(missing.statusCode).toBe(400);
    const key = crypto.randomUUID();
    expect((await resync("invalid")).statusCode).toBe(400);
    const pair = await Promise.all([resync(key), resync(key)]);
    expect(pair.map(r => r.statusCode)).toEqual([200, 200]);
    expect(pair.map(r => r.json().jobsEnqueued).sort()).toEqual([0, 1]);
    await db.backendUser.create({ data: { userId, backendId: unassignedId } });
    const second = await resync(key);
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ jobsEnqueued: 0, replayed: true });
    expect(await db.auditEvent.count({ where: {
      targetId: String(userId), action: "admin.user.resync",
    } })).toBe(1);
    expect(await db.syncJob.count({ where: { userId, backendId: unassignedId } })).toBe(0);
    expect(await db.syncJob.count({ where: { userId, backendId: assignedId, action: "resync" } })).toBe(1);
  });
});

describe("SEC-013 flow hygiene", () => {
  /**
   * Starts a login and returns the opaque flow cookie plus the flow the
   * fake issued, so tests can address the server-side flow record.
   */
  async function startLogin(): Promise<{ cookie: string; flow: OidcFlow }> {
    const res = await app.inject({ method: "GET", url: "/auth/login" });
    const flowCookie = res.cookies.find((c) => c.name === "portal_flow");
    expect(flowCookie).toBeDefined();
    const flow = issuedFlows[issuedFlows.length - 1]!;
    return { cookie: `${flowCookie!.name}=${flowCookie!.value}`, flow };
  }

  const callbackUrl = (code: string, state: string) =>
    `/auth/callback?code=${code}&state=${encodeURIComponent(state)}`;

  it("issues an opaque portal_flow cookie: 43 base64url chars, no readable JSON", async () => {
    const res = await app.inject({ method: "GET", url: "/auth/login" });
    const flowCookie = res.cookies.find((c) => c.name === "portal_flow");
    expect(flowCookie).toBeDefined();
    expect(flowCookie!.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The old base64-JSON leak must be gone: no decodable state/nonce inside.
    const decoded = Buffer.from(flowCookie!.value, "base64url").toString("utf8");
    expect(decoded).not.toContain("state-http-test");
    expect(decoded).not.toContain("codeVerifier");
  });

  it("simultaneous callbacks with the same cookie: exactly one 302, one 403; retry rejected", async () => {
    const { cookie, flow } = await startLogin();
    const url = callbackUrl("allow-sec013", flow.state);
    const [first, second] = await Promise.all([
      app.inject({ method: "GET", url, headers: { cookie } }),
      app.inject({ method: "GET", url, headers: { cookie } }),
    ]);
    const statuses = [first.statusCode, second.statusCode].sort();
    expect(statuses).toEqual([302, 403]);
    // The losing attempt is not merely late — replaying is rejected again.
    const retry = await app.inject({ method: "GET", url, headers: { cookie } });
    expect(retry.statusCode).toBe(403);
    expect(retry.json().error.code).toBe("AUTH_FAILED");
  });

  it.each(["&error=access_denied", "&state=duplicate"])("rejects ambiguous callback %s", async extra => {
    const { cookie, flow } = await startLogin();
    const url = callbackUrl("allow-sec013", flow.state);
    expect((await app.inject({url: url + extra, headers:{cookie}})).statusCode).toBe(403);
    expect((await app.inject({url, headers:{cookie}})).statusCode).toBe(403);
  });

  it("a mismatched state consumes the flow; the correct callback cannot revive it", async () => {
    const { cookie, flow } = await startLogin();
    const wrong = await app.inject({
      method: "GET",
      url: callbackUrl("allow-sec013", "WRONG-SEC013-STATE"),
      headers: { cookie },
    });
    expect(wrong.statusCode).toBe(403);
    expect(wrong.json().error.code).toBe("AUTH_FAILED");

    const retry = await app.inject({
      method: "GET",
      url: callbackUrl("allow-sec013", flow.state),
      headers: { cookie },
    });
    expect(retry.statusCode).toBe(403);
    expect(retry.json().error.code).toBe("AUTH_FAILED");
  });

  it("an expired server-side flow is rejected even with cookie and correct state", async () => {
    const { cookie, flow } = await startLogin();
    // Force expiry server-side; the cookie alone must not authorise anything.
    await db.authFlow.updateMany({
      where: { state: flow.state },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const res = await app.inject({
      method: "GET",
      url: callbackUrl("allow-sec013", flow.state),
      headers: { cookie },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("AUTH_FAILED");
  });

  it("a flow row whose issuer was swapped is rejected at callback", async () => {
    const { cookie, flow } = await startLogin();
    await db.authFlow.updateMany({
      where: { state: flow.state },
      data: { issuer: "https://evil.example.test" },
    });
    const res = await app.inject({
      method: "GET",
      url: callbackUrl("allow-sec013", flow.state),
      headers: { cookie },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("AUTH_FAILED");
  });

  it("GET /api/admin/jobs with an invalid status query is 400 INVALID_REQUEST", async () => {
    const admin = await seedUser("sub-http-sec013-jobs", "ADMIN");
    const res = await app.inject({
      method: "GET",
      url: "/api/admin/jobs?status=NOT_A_STATUS",
      headers: { cookie: `${cfg.cookieName}=${admin.sessionId}` },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("INVALID_REQUEST");
  });
});

it.each([{ groupRoleMap: "ops:ADMIN" }, { vpnAllowedGroups: "different" }])(
  "rejects old admin sessions after configuration change %j", async change => {
    const admin = await seedUser(`old-${Object.keys(change)[0]}`, "ADMIN");
    const other = await buildApp({ db, logger: pino({level:"silent"}), oidc: fakeOidc(), config: {...cfg, ...change} });
    try {
      const res = await other.inject({ url: "/api/admin/jobs", headers: {cookie: `${cfg.cookieName}=${admin.sessionId}`} });
      expect(res.statusCode).toBe(401);
      expect(await db.session.count({where:{userId:admin.userId}})).toBe(0);
    } finally { await other.close(); }
  });

async function loginAuditCase(code: string) {
  const login = await app.inject({url:"/auth/login"});
  const handle = login.cookies.find(c => c.name === "portal_flow")!.value;
  return app.inject({url:`/auth/callback?state=state-http-test&code=${code}`, headers:{cookie: `portal_flow=${handle}`}});
}

it("returns only disabled status on a verified alternate login, without issuing a session", async () => {
  const {observeIdentity} = await import("../../src/services/directory-status.js");
  const owner = await db.user.create({data:{issuer:"https://other.invalid",subject:"main-sub",displayName:"private",
    identities:{create:[{issuer:"https://other.invalid",subject:"main-sub"},{issuer:ISSUER,subject:"alt-sub"}]}}});
  await observeIdentity(db,{issuer:"https://other.invalid",subject:"main-sub"},"DISABLED",new Date(),900);
  const res = await loginAuditCase("alternate");
  expect(res.statusCode).toBe(403);
  expect(res.json().error.code).toBe("PROFILE_DISABLED");
  expect(res.body).not.toContain("private");
  expect(res.body).not.toContain("other.invalid");
  expect(res.cookies.some(c => c.name === cfg.cookieName && c.value)).toBe(false);
  expect(await db.session.count({where:{userId:owner.id}})).toBe(0);
  expect(await db.user.count({where:{subject:"alt-sub"}})).toBe(0);
});

it("does not audit login success while revocation is pending", async () => {
  const {userId} = await seedUser("sub-pending", "USER");
  await db.user.update({where:{id:userId},data:{status:"REVOKE_PENDING"}});
  expect((await loginAuditCase("pending")).statusCode).toBe(403);
  const where = {targetId:String(userId),targetType:"user"};
  expect(await db.auditEvent.count({where:{...where,action:"auth.login"}})).toBe(0);
  expect(await db.auditEvent.count({where:{...where,action:"auth.login.denied"}})).toBe(1);
});

it("rolls back login success on session insert failure", async () => {
  const successes = () => db.auditEvent.count({where:{action:"auth.login",success:true}});
  const before = await successes();
  await db.$executeRaw`ALTER TABLE "Session" ADD CONSTRAINT test_no_session CHECK(false) NOT VALID`;
  try {
    expect((await loginAuditCase("allow-sec013")).statusCode).toBe(500);
    expect(await successes()).toBe(before);
  } finally { await db.$executeRaw`ALTER TABLE "Session" DROP CONSTRAINT test_no_session`; }
});

it("refreshes changed rules before serving and queues a denied assignment once", async () => {
  const { refreshPolicies } = await import("../../src/services/policy-refresh.js");
  const { findOrCreateUser } = await import("../../src/services/identity.js");
  const {userId} = await findOrCreateUser(db, {
    issuer:ISSUER,subject:"refresh-rules",displayName:"Refresh",groups:["vpn-users"],active:true,groupsComplete:true,
  }, {allowedGroups:["vpn-users"],roleMap:{"vpn-users":"ADMIN"},revision:policyRevision({...cfg,groupRoleMap:"vpn-users:ADMIN"})});
  await createSession(db,userId,600);
  const backend = await db.backend.create({data:{kind:"test",name:"refresh",baseUrl:"https://example.invalid",credentialsRef:"ref"}});
  await db.backendUser.create({data:{userId,backendId:backend.id,desiredStatus:"enabled"}});
  const legacy = await seedUser("legacy-no-revision", "ADMIN");
  await db.user.update({where:{id:legacy.userId},data:{policyRevision:null}});
  await refreshPolicies(db,cfg);
  expect(await db.user.findUniqueOrThrow({where:{id:legacy.userId}})).toMatchObject({
    status:"DISABLED",enabledByPolicy:false,role:"USER",
  });
  expect(await db.session.count({where:{userId:legacy.userId}})).toBe(0);
  const read = () => db.user.findUniqueOrThrow({where:{id:userId}});
  expect(await read()).toMatchObject({role:"USER",enabledByPolicy:true});
  expect(await db.session.count({where:{userId}})).toBe(0);
  const deny = {...cfg,vpnAllowedGroups:"other"};
  await refreshPolicies(db,deny);
  await refreshPolicies(db,deny);
  expect(await read()).toMatchObject({enabledByPolicy:false,status:"DISABLED"});
  expect(await db.syncJob.count({where:{userId,action:"suspend"}})).toBe(1);
});
it("filters and sorts admin results before pagination; summary is role guarded", async () => {
  const admin = await seedUser("operator-query", "OPERATOR");
  const cookies = {[cfg.cookieName]:admin.sessionId};
  const first = await seedUser("A-SearchCheck", "USER");
  await seedUser("B-SearchCheck", "USER");
  const url = '/api/admin/users?q=searchcheck&sort=displayName&dir=desc&limit=1&offset=1&status=ACTIVE';
  const res = await app.inject({url,cookies});
  expect(res.json()).toMatchObject({total:2,users:[{id:first.userId}]});
  expect((await app.inject({url:'/api/admin/users?sort=secret',cookies})).statusCode).toBe(400);
  const summary='/api/admin/summary';
  expect((await app.inject({url:summary,cookies:{[cfg.cookieName]:first.sessionId}})).statusCode).toBe(403);
  expect((await app.inject({url:summary,cookies})).json()).toMatchObject({total:await db.user.count(),pending:await db.syncJob.count({where:{status:'PENDING'}})});
});

it("keeps personal APIs out of caches and limits subscription metadata to the owner", async () => {
  const {userId, sessionId} = await seedUser("ui-owner", "USER");
  const other = await seedUser("ui-other", "USER");
  const cookies = {[cfg.cookieName]: sessionId};
  const backend = await db.backend.create({data:{kind:"swg",name:"ui",baseUrl:"https://panel.invalid",credentialsRef:"private"}});
  for (const id of [userId,other.userId]) await db.vpnDevice.create({data:{userId:id,backendId:backend.id,protocol:"CSQTT",title:id===userId?"Laptop":"Private",subscriptionCiphertext:"opaque"}});
  const url = "/api/me/subscriptions";
  const res = await app.inject({url,cookies});
  expect(res.statusCode).toBe(200);
  expect(res.json().devices).toEqual([{id:expect.any(Number),title:"Laptop",protocol:"CSQTT",available:false}]);
  for (const path of [url,"/api/me","/api/me/access"]) {
    expect((await app.inject({url:path,cookies})).headers["cache-control"]).toContain("no-store");
  }
  expect((await app.inject({url:url+"?userId=1",cookies})).statusCode).toBe(400);
  expect((await app.inject({url})).statusCode).toBe(401);
});
it("reveals only confirmed, owner-bound CSQTT with CSRF and rejects transplanted ciphertext", async () => {
  const {createCipheriv,randomBytes} = await import("node:crypto");
  const key = randomBytes(32);
  const local = await buildApp({config: {...cfg,...{subscriptionKeyHex:key.toString("hex")}},db,logger:pino({level:"silent"}),oidc:fakeOidc()});
  try {
    const {userId,sessionId}=await seedUser("ui-reveal","USER");
    const cookies = {[cfg.cookieName]:sessionId};
    const headers = {"x-csrf-token":(await local.inject({url:"/api/me",cookies})).json().csrfToken};
    await db.userGroup.create({data:{user:{connect:{id:userId}},group:{connectOrCreate:{where:{providerId_name:{providerId:ISSUER,name:"vpn-users"}},create:{providerId:ISSUER,name:"vpn-users"}}}}});
    const backend = await db.backend.create({data:{kind:"swg",name:"ui-reveal",baseUrl:"https://panel.invalid",credentialsRef:"private"}});
    const backendId=backend.id;
    await db.backendUser.create({data:{userId,backendId,confirmedStatus:"enabled",lastSyncedAt:new Date()}});
    const device = await db.vpnDevice.create({data:{userId,backendId,title:"phone",protocol:"CSQTT",confirmedStatus:"enabled"}});
    const url=`/api/me/subscriptions/${device.id}/reveal`;
    const reveal=()=>local.inject({url,method:"POST",cookies,headers});
    expect((await local.inject({url,method:"POST",cookies})).statusCode).toBe(403);
    expect((await reveal()).statusCode).toBe(404);
    const link="https://example.invalid/test-only";
    async function store(owner:number) {
      const iv=randomBytes(12);
      const cipher=createCipheriv("aes-256-gcm",key,iv);
      cipher.setAAD(Buffer.from(`vpn:v1:${owner}:${backendId}:${device.id}`));
      const data=Buffer.concat([cipher.update(link),cipher.final()]);
      const subscriptionCiphertext="v1."+[iv,data,cipher.getAuthTag()].map(b=>b.toString("base64url")).join(".");
      await db.vpnDevice.update({where:{id:device.id},data:{subscriptionCiphertext}});
    }
    await store(userId+1);expect((await reveal()).statusCode).toBe(503);
    await store(userId);const success=await reveal();expect(success.json()).toEqual({url:link});
    expect(success.headers["cache-control"]).toContain("no-store");
    const list=await local.inject({url:"/api/me/subscriptions",cookies});
    expect(list.json().devices[0].available).toBe(true);expect(list.body).not.toContain(link);
    await db.backend.update({where:{id:backendId},data:{kind:"unknown"}});
    expect((await reveal()).statusCode).toBe(404);
    let opened = 0;
    const reference = await buildApp({config:cfg, db,logger:pino({level:"silent"}),oidc:fakeOidc(),
      panelModules:[{kind:"reference", subscription: () => ({kind:"file",open:()=>{opened++;return "fixture-only";}})}]});
    try {
      await db.backend.update({where:{id:backendId},data:{kind:"reference"}});
      const metadata = await reference.inject({url:"/api/me/subscriptions",cookies});
      expect(metadata.json().devices[0]).toMatchObject({available:true,format:"file"});
      expect(metadata.body).not.toContain("fixture-only");
      expect(opened).toBe(0);
      const read = () => reference.inject({url,method:"POST",cookies,headers});
      expect((await read()).json()).toEqual({format:"file",content:"fixture-only"});
      await db.backendUser.updateMany({where:{userId},data:{desiredStatus:"disabled"}});
      expect((await read()).statusCode).toBe(404);
      expect(opened).toBe(1);
    } finally { await reference.close(); }
    await db.backend.update({where:{id:backendId},data:{kind:"swg"}});
    expect((await reveal()).statusCode).toBe(404);
  } finally {await local.close()}
});

it("queue console filters before cursor pagination and isolates overdue work", async () => {
  const {sessionId} = await seedUser("queue-operator", "OPERATOR");
  const owner = await seedUser("queue-owner", "USER");
  const panel = await db.backend.create({data:{name:"queue-lab",kind:"fixture",baseUrl:"https://private.invalid",credentialsRef:"hidden"}});
  const scope = `backendId=${panel.id}&userId=${owner.userId}`;
  const get = (query:string, session=sessionId) => app.inject({url:`/api/admin/jobs?${query}`,cookies:{[cfg.cookieName]:session}});
  const add = (status:"FAILED"|"UNSUPPORTED"|"PENDING"|"RUNNING", time:Date, userId=owner.userId) =>
    db.syncJob.create({data:{backendId:panel.id,userId,status,action:"suspend",availableAt:time,
      startedAt:status==="RUNNING"?time:null,idempotencyKey:crypto.randomUUID(),payloadJson:{private:"hidden"}}});
  const old = new Date(Date.now()-600000);
  const summary = async () => (await app.inject({url:"/api/admin/summary",cookies:{[cfg.cookieName]:sessionId}})).json();
  const baseline = await summary();
  const first = await add("FAILED",old);
  const second = await add("UNSUPPORTED",old);
  const pending = await add("PENDING",old);
  const running = await add("RUNNING",old);
  await add("PENDING",new Date(Date.now()+60000));
  await add("RUNNING",new Date());
  await add("FAILED",old,(await seedUser("queue-other","USER")).userId);
  expect(await summary()).toMatchObject({issues:baseline.issues+3,overdue:baseline.overdue+2,running:baseline.running+2});
  const issues = `${scope}&view=issues&limit=1`;
  expect((await get(issues,owner.sessionId)).statusCode).toBe(403);
  const page = await get(issues);
  expect(page.json()).toMatchObject({jobs:[{id:second.id,retryCandidate:false}],nextBefore:second.id});
  expect(page.body).not.toContain("hidden");
  await add("FAILED",old);
  expect((await get(`${issues}&before=${second.id}`)).json()).toMatchObject({jobs:[{id:first.id}],nextBefore:null});
  expect((await get(`${scope}&view=overdue`)).json().jobs.map((j:{id:number})=>j.id)).toEqual([running.id,pending.id]);
  for(const invalid of ["view=bogus","view=issues&status=DONE","before=-1","backendId=0","userId=1e2","userId=2147483648"])
    expect((await get(invalid)).statusCode).toBe(400);
  await db.syncJob.deleteMany({where:{backendId:panel.id}});
});

it("xui gate exposes only operator inventory", async () => {
  const get = (sessionId: string) => app.inject({url:"/api/admin/panels",cookies:{[cfg.cookieName]:sessionId}});
  expect((await get((await seedUser("inventory-user","USER")).sessionId)).statusCode).toBe(403);
  const b = await db.backend.create({data:{name:"lab",kind:"3xui",baseUrl:"https://private.invalid",credentialsRef:"hidden"}});
  const owner = (await seedUser("inventory-owner","USER")).userId;
  for (const [policy, desiredStatus] of [["gone","removed_unverified"],["live","enabled"]] as const)
    await db.vpnDevice.create({data:{userId:owner,backendId:b.id,protocol:"CSQTT",title:policy,policy,desiredStatus}});
  const res = await get((await seedUser("inventory-admin","ADMIN")).sessionId);
  expect(res.json().panels.find((p:{id:number})=>p.id===b.id)).toEqual({id:b.id,name:"lab",kind:"3xui",enabled:true,assignments:0,queued:0,issues:0,unverified:1});
});

it("xui gate refreshes an existing subscription once and rejects a concurrent block", async () => {
    const { runXuiRefresh, runLocalXui } = await import("../../src/workers/xui.js");
    const { userId, sessionId } = await seedUser("ui-refresh", "USER");
    await db.userGroup.create({ data: { user: { connect: { id: userId } }, group: { connectOrCreate: {
      where: { providerId_name: { providerId: ISSUER, name: "vpn-users" } },
      create: { providerId: ISSUER, name: "vpn-users" },
    } } } });
    const { id: backendId } = await db.backend.create({ data: { kind: "3xui", name: "local-refresh",
      baseUrl: "https://panel.invalid", credentialsRef: "test" } });
    const externalResourceId = "portal-" + "af".repeat(16);
    const a = await db.backendUser.create({ data: { userId, backendId, externalResourceId,
      confirmedStatus: "enabled", lastSyncedAt: new Date() } });
    const { id: deviceId } = await db.vpnDevice.create({ data: { userId, backendId, protocol: "VLESS",
      title: "work", backendResourceId: externalResourceId, confirmedStatus: "enabled" } });
    const binding = { userId, backendId, deviceId, assignmentId: a.id, version: a.version, externalResourceId };
    const key = "ac".repeat(32);
    const backend = await db.backend.findUniqueOrThrow({where:{id:backendId}});
    const enqueue = () => db.syncJob.create({data:{userId,backendId,action:"resync",
      idempotencyKey:`resync:${userId}:${backendId}:${crypto.randomUUID()}`,payloadJson:{assignmentId:a.id,version:a.version}}});
    const run = (seal:()=>Promise<string>) => runXuiRefresh(db,backend,{...cfg,subscriptionKeyHex:key},seal);
    const encrypted = encryptVlessUrl(key,"https://sub.invalid/links/test",binding);
    const stored = async () => (await db.vpnDevice.findUniqueOrThrow({where:{id:deviceId}})).subscriptionCiphertext;
    await enqueue();
    const env = { XUI_BACKEND_ID:String(backendId), XUI_INBOUND_ID:"1", XUI_PANEL_GUID:crypto.randomUUID(),
      XUI_TOKEN:"test", XUI_DERIVATION_KEY_HEX:"ef".repeat(32), XUI_SUB_BASE:"https://sub.invalid/links/" };
    await expect(runLocalXui(db,{...cfg,subscriptionKeyHex:key},env)).rejects.toThrow("XUI_CONFIG");
    const refresh = () => run(async()=>encrypted);
    expect((await Promise.all([refresh(),refresh()])).sort()).toEqual(["DONE","IDLE"]);
    expect(await stored()).toBe(encrypted);
    const failed = await enqueue();
    expect(await run(async()=>{throw new Error("private");})).toBe("PENDING");
    expect(await db.syncJob.findUnique({where:{id:failed.id}})).toMatchObject({attempts:1,lastError:"XUI_SUB_UNVERIFIED"});
    await enqueue();
    expect(await run(async()=>{
      await db.user.update({where:{id:userId},data:{adminBlocked:true}});
      return encryptVlessUrl(key,"https://sub.invalid/links/new",binding);
    })).toBe("SUPERSEDED");
    expect(await stored()).toBe(encrypted);
    await db.backend.update({where:{id:backendId},data:{baseUrl:"http://127.0.0.1:2053",credentialsRef:"env:XUI_TOKEN"}});
    await enqueue();
    expect(await runLocalXui(db,{...cfg,subscriptionKeyHex:key},env)).toBe("SUPERSEDED");
});

it("stores and reveals VLESS only for the confirmed owner and exact assignment revision", async () => {
  const key = "ac".repeat(32);
  const local = await buildApp({
    config: { ...cfg, subscriptionKeyHex: key },
    db,
    logger: pino({ level: "silent" }),
    oidc: fakeOidc(),
  });
  try {
    const { userId, sessionId } = await seedUser("ui-vless", "USER");
    const other = await seedUser("ui-other-vless", "USER");
    await db.userGroup.create({
      data: {
        user: { connect: { id: userId } },
        group: {
          connectOrCreate: {
            where: {
              providerId_name: { providerId: ISSUER, name: "vpn-users" },
            },
            create: { providerId: ISSUER, name: "vpn-users" },
          },
        },
      },
    });
    const { id: backendId } = await db.backend.create({
      data: {
        kind: "3xui",
        name: "local-vless",
        baseUrl: "https://panel.invalid",
        credentialsRef: "test",
      },
    });
    const externalResourceId = "portal-" + "af".repeat(16);
    const a = await db.backendUser.create({
      data: {
        userId,
        backendId,
        externalResourceId,
        confirmedStatus: "enabled",
        lastSyncedAt: new Date(),
      },
    });
    const { id: deviceId } = await db.vpnDevice.create({
      data: {
        userId,
        backendId,
        protocol: "VLESS",
        title: "work",
        backendResourceId: externalResourceId,
        confirmedStatus: "enabled",
      },
    });
    const binding = {
      userId,
      backendId,
      deviceId,
      assignmentId: a.id,
      version: a.version,
      externalResourceId,
    };
    const link = "https://sub.invalid/links/" + "bc".repeat(16);
    const encrypted = encryptVlessUrl(key, link, binding);
    const store = (value: string) =>
      db.$transaction((tx) => storeVlessSubscription(tx, binding, value, key));
    const cookies = { [cfg.cookieName]: sessionId };
    const auth = async (id: string) => {
      const cookie = { [cfg.cookieName]: id };
      return {
        cookies: cookie,
        headers: {
          "x-csrf-token": (
            await local.inject({ url: "/api/me", cookies: cookie })
          ).json().csrfToken,
        },
      };
    };
    const url = `/api/me/subscriptions/${deviceId}/reveal`;
    const headers = await auth(sessionId);
    const reveal = () => local.inject({ url, method: "POST", ...headers });
    await store(encrypted);
    const stored = await db.vpnDevice.findUniqueOrThrow({
      where: { id: deviceId },
    });
    expect(stored.subscriptionCiphertext).toBe(encrypted);
    const list = await local.inject({ url: "/api/me/subscriptions", cookies });
    expect(list.json().devices[0].available).toBe(true);
    expect(list.body).not.toContain(link);
    expect(
      (await local.inject({ url, method: "POST", cookies })).statusCode,
    ).toBe(403);
    expect(
      (
        await local.inject({
          url,
          method: "POST",
          ...(await auth(other.sessionId)),
        })
      ).statusCode,
    ).toBe(404);
    const response = await reveal();
    expect(response.json()).toEqual({ url: link });
    expect(response.headers["cache-control"]).toContain("no-store");
    await expect(
      store(encryptVlessUrl(key, link, { ...binding, deviceId: deviceId + 1 })),
    ).rejects.toThrow();
    await db.backendUser.update({
      where: { id: a.id },
      data: { version: { increment: 1 } },
    });
    await expect(store(encrypted)).rejects.toThrow("STALE_SUBSCRIPTION");
    expect((await reveal()).statusCode).toBe(503);
    await db.backendUser.update({
      where: { id: a.id },
      data: { desiredStatus: "disabled" },
    });
    expect((await reveal()).statusCode).toBe(404);
  } finally {
    await local.close();
  }
});

async function xuiLab(slot = "office") {
  const guid = crypto.randomUUID();
  const profile = {
    id: slot,
    base: "https://panel.invalid",
    guid,
    subBase: "https://sub.invalid/links/",
  };
  const config = loadConfig({
    DATABASE_URL,
    OIDC_ISSUER_URL: ISSUER,
    OIDC_CLIENT_ID: "portal-client",
    VPN_ALLOWED_GROUPS: "vpn-users",
    XUI_PROFILES: JSON.stringify([profile]),
    [`XUI_${slot.toUpperCase()}_TOKEN`]: "sensitive-token",
    [`XUI_${slot.toUpperCase()}_KEY`]: "ab".repeat(32),
    SUBSCRIPTION_KEY_HEX: "ef".repeat(32),
  });
  const calls: string[] = [];
  const local = await buildApp({
    config,
    db,
    logger: pino({ level: "silent" }),
    oidc: fakeOidc(),
    xuiFetch: async (url) => {
      calls.push(String(url));
      return Response.json({
        success: true,
        obj: String(url).endsWith("status")
          ? { panelGuid: guid, panelVersion: "3.12.0" }
          : [
              {
                id: 9,
                enable: true,
                protocol: "vless",
                port: 443,
                settings: "private",
              },
              { id: 10, enable: false, protocol: "vless", port: 1443 },
            ],
      });
    },
  });
  const auth = async (sessionId: string) => {
    const cookies = { [config.cookieName]: sessionId };
    return {
      cookies,
      headers: {
        "x-csrf-token": (await local.inject({ url: "/api/me", cookies })).json()
          .csrfToken,
      },
    };
  };
  const admin = await auth(
    (await seedUser(crypto.randomUUID(), "ADMIN")).sessionId,
  );
  const payload = {
    name: crypto.randomUUID(),
    profile: slot,
    inboundId: 9,
    provider: "default",
    group: "vpn-users",
    limit: 2,
    enabled: true,
  };
  const url = "/api/admin/xui";
  return { local, config, calls, admin, payload, auth, url };
}

// Stateful panel mock for the ADR-0008 delete path: a client is present,
// bulkDel removes it, and readback confirms absence.
function xuiDeleteLab(slot = "removal") {
  const guid = crypto.randomUUID();
  const profile = { id: slot, base: `https://${slot}.invalid`, guid, subBase: "https://sub.invalid/links/" };
  const config = loadConfig({
    DATABASE_URL,
    OIDC_ISSUER_URL: ISSUER,
    OIDC_CLIENT_ID: "portal-client",
    VPN_ALLOWED_GROUPS: "vpn-users",
    XUI_PROFILES: JSON.stringify([profile]),
    [`XUI_${slot.toUpperCase()}_TOKEN`]: "sensitive-token",
    [`XUI_${slot.toUpperCase()}_KEY`]: "ab".repeat(32),
    SUBSCRIPTION_KEY_HEX: "ef".repeat(32),
  });
  const clients: { email: string; id: string; subId: string; enable: boolean }[] = [];
  const bulkDel: unknown[] = [];
  const send = async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (u.endsWith("server/status"))
      return Response.json({ success: true, obj: { panelGuid: guid, panelVersion: "3.12.0" } });
    if (u.endsWith("clients/bulkDel")) {
      const body = JSON.parse(String(init?.body));
      bulkDel.push(body);
      for (const email of body.emails) {
        const i = clients.findIndex((c) => c.email === email);
        if (i >= 0) clients.splice(i, 1);
      }
      return Response.json({ success: true, msg: "", obj: { deleted: body.emails.length } });
    }
    if (u.endsWith("inbounds/list"))
      return Response.json({ success: true, obj: [{ id: 9, nodeId: null, enable: true, protocol: "vless", port: 443, settings: { clients: [...clients] } }] });
    return Response.json({ success: false });
  };
  return { config, guid, clients, bulkDel, send, key: "ab".repeat(32) };
}

describe("managed panel scenarios",()=>{
// This file shares a disposable database. Do not let members seeded by unrelated
// cases enter the next panel's automatic rollout or consume its worker ticks.
beforeEach(async()=>{
  await db.userGroup.deleteMany({where:{group:{providerId:ISSUER,name:"vpn-users"}}});
});

it.each(["fresh","existing","legacy","rotate"])("Native slot release: %s", async scenario => {
  const profile = `native_${scenario}`;
  const {config,guid,key}=xuiDeleteLab(profile);
  const revision=crypto.randomUUID();
  const backend = await db.backend.create({data:{name:profile,kind:"3xui",enabled:true,
    credentialsRef:`xui:${profile}`,baseUrl:config.xuiProfiles![0]!.base,
    capabilitiesJson:{profile,guid,revision,protocol:"CSQTT",native:true,inboundId:9,
      provider:"default",group:"vpn-users",limit:1}}});
  const backendId=backend.id;
  const {userId,sessionId}=await seedUser(profile,"USER");
  const group=await db.group.upsert({where:{providerId_name:{providerId:ISSUER,name:"vpn-users"}},
    create:{providerId:ISSUER,name:"vpn-users"},update:{}});
  await db.userGroup.create({data:{userId,groupId:group.id}});
  await db.backendUser.create({data:{userId,backendId,desiredStatus:"enabled",confirmedStatus:"enabled",lastSyncedAt:new Date()}});
  const d=await db.vpnDevice.create({data:{userId,backendId,title:"Phone",protocol:"CSQTT",confirmedStatus:"enabled"}});
  const identity=vlessIdentity({deviceId:d.id,inboundId:9,panelGuid:guid},key);
  await db.vpnDevice.update({where:{id:d.id},data:{backendResourceId:identity.email}});
  let present=false,writes=0;
  const send:typeof fetch=async (url,init)=>{
    if(init?.method==="POST") writes++;
    const path=String(url).split("/panel/api/").pop();
    const obj=path==="server/status" ? {panelGuid:guid,panelVersion:"3.12.0-lucx.431"} :
      path==="inbounds/list" ? [{id:9,protocol:"csqtt",enable:true,port:443,settings:{clients:[]}}] :
      path==="clients/list" ? (present?[{...identity,uuid:identity.id,inboundIds:[9]}]:[]) : null;
    return Response.json({success:true,obj});
  };
  const local=await buildApp({config,db,logger:pino({level:"silent"}),oidc:fakeOidc(),xuiFetch:send});
  try {
    const cookies={[config.cookieName]:sessionId};
    const headers={"x-csrf-token":(await local.inject({url:"/api/me",cookies})).json().csrfToken};
    const url="/api/me/devices";
    const slots=async()=> (await local.inject({url,cookies})).json().panels[0];
    const reserve=()=>local.inject({url,method:"POST",cookies,headers,payload:{backendId,title:"Phone"}});
    expect((await local.inject({url:`${url}/${d.id}/${scenario==="rotate"?"rotate":"remove"}`,method:"POST",cookies,headers})).statusCode).toBe(202);
    const {runManagedOnce}=await import("../../src/workers/managed-xui.js");
    const tick=()=>runManagedOnce(db,config,backendId,send);
    const job=await db.syncJob.findFirstOrThrow({where:{userId,backendId,action:"suspend"}});
    if (scenario==="fresh" || scenario==="rotate") {
      expect(await tick()).toBe("FAILED");
      expect((await db.syncJob.findUniqueOrThrow({where:{id:job.id}})).lastError).toBe("PANEL_REMOVED_UNVERIFIED");
    }
    if(scenario==="rotate") {
      expect((await slots()).used).toBe(1);
      expect((await reserve()).statusCode).toBe(409);
      return;
    }
    if(scenario!=="fresh") {
      // Restore an old version's unresolved device, including a generic error.
      const {removalBinding}=await import("../../src/services/retry-removal.js");
      const where={id:job.id};
      await db.syncJob.update({where,data:{status:"FAILED",attempts:1,completedAt:new Date(),
        lastError:scenario==="legacy"?"BACKEND_UNAVAILABLE":"PANEL_REMOVED_UNVERIFIED",
        payloadJson:{...job.payloadJson as object,binding:removalBinding(userId,backend,d.id,identity.email)},
      }});
      const offline=async()=>{throw Error("offline")};
      await runManagedOnce(db,config,backendId,offline);
      expect((await slots()).used).toBe(1);
      await db.syncJob.update({where,data:{availableAt:new Date(0)}});
      present=true;
      await tick();
      expect((await slots()).used).toBe(1);
      present=false;
      await db.syncJob.update({where,data:{availableAt:new Date(0)}});
      await tick();
    }
    await tick();
    expect(writes).toBe(0);
    expect(await slots()).toMatchObject({used:0,issued:[]});
    expect(await db.vpnDevice.findUniqueOrThrow({where:{id:d.id}})).toMatchObject({
      backendResourceId:identity.email,subscriptionCiphertext:null,desiredStatus:"removed_unverified",
    });
    expect(await db.auditEvent.count({where:{action:"device.slot_released",targetId:String(d.id)}})).toBe(1);
    expect((await local.inject({url:"/api/me/subscriptions",cookies})).json().devices).toEqual([]);
    expect((await db.syncJob.findUniqueOrThrow({where:{id:job.id}})).status).toBe("FAILED");
    expect(await db.syncJob.count({where:{userId,backendId,action:"provision"}})).toBe(0);
    expect((await reserve()).statusCode).toBe(201);
    expect((await reserve()).statusCode).toBe(409);
  } finally {await local.close()}
});

it.each(["normal","admin","auto","auth401","auth403","upgrade","race","refused"])("managed xui removal deletes the client, confirms absence, and records disabled: %s", async scenario => {
  const { config, guid, clients, bulkDel, send } = xuiDeleteLab(`removal_${scenario}`);
  const local = await buildApp({ config, db, logger: pino({ level: "silent" }), oidc: fakeOidc(), xuiFetch: send });
  try {
    const adminSession = (await seedUser(`removal-admin-${scenario}`, "ADMIN")).sessionId;
    const cookies = { [config.cookieName]: adminSession };
    const csrf = (await local.inject({ url: "/api/me", cookies })).json().csrfToken;
    const admin = await local.inject({
      url: "/api/admin/xui", method: "POST", cookies,
      headers: { "x-csrf-token": csrf },
      payload: { name: crypto.randomUUID(), profile: `removal_${scenario}`, inboundId: 9, provider: "default", group: "vpn-users", limit: 2, enabled: true },
    });
    expect(admin.statusCode).toBe(200);
    const backendId = admin.json().id;
    const { userId } = await seedUser(`removal-target-${scenario}`, "USER");
    await db.userGroup.create({ data: { userId, groupId: (await db.group.upsert({ where: { providerId_name: { providerId: ISSUER, name: "vpn-users" } }, create: { providerId: ISSUER, name: "vpn-users" }, update: {} })).id } });
    const assignment = await db.backendUser.create({ data: { userId, backendId, desiredStatus: "disabled", version: 1 } });
    const device = await db.vpnDevice.create({ data: { userId, backendId, protocol: "VLESS", policy: "xui-slot:dev", title: "Laptop", desiredStatus: "enabled", confirmedStatus: "enabled" } });
    const identity = vlessIdentity({ panelGuid: guid, deviceId: device.id, inboundId: 9 }, "ab".repeat(32));
    await db.vpnDevice.update({ where: { id: device.id }, data: { backendResourceId: identity.email } });
    clients.push({ ...identity });
    const legacy = await db.syncJob.create({data:{userId,backendId,action:"suspend",availableAt:new Date(0),
      idempotencyKey:`suspend:${assignment.id}:1`,payloadJson:{assignmentId:assignment.id,version:1}}});
    await db.syncJob.create({ data: { userId, backendId, action: "suspend", idempotencyKey: `suspend:${assignment.id}:1:${device.id}`, payloadJson: { assignmentId: assignment.id, version: 1, deviceId: device.id } } });
    const { runManagedOnce } = await import("../../src/workers/managed-xui.js");
    if (["upgrade", "race", "refused"].includes(scenario)) {
      const where = {idempotencyKey:`suspend:${assignment.id}:1:${device.id}`};
      const upgraded: typeof send = (url, init) => String(url).endsWith("server/status")
        ? Promise.resolve(Response.json({success:true,obj:{panelGuid:guid,panelVersion:"9.99.0"}})) : send(url,init);
      expect(await runManagedOnce(db,config,backendId,upgraded)).toBe("UNSUPPORTED");
      const refused = await db.syncJob.findUniqueOrThrow({where});
      expect(refused).toMatchObject({attempts:1,lastError:"BACKEND_UNSUPPORTED"});
      expect(refused.availableAt.getTime()).toBeGreaterThan(Date.now()+290000);
      const listed = async () => (await local.inject({url:"/api/admin/jobs?status=UNSUPPORTED",cookies}))
        .json().jobs.find((j:{id:number})=>j.id===refused.id);
      expect(await listed()).toMatchObject({retryCandidate:true,recoveryCheckAt:refused.availableAt.toISOString()});
      await db.syncJob.update({where,data:{attempts:7}});
      expect(await listed()).toMatchObject({retryCandidate:true,recoveryCheckAt:null});
      await db.syncJob.update({where,data:{attempts:1}});
      const retry = (attempts:number) => local.inject({url:`/api/admin/jobs/${refused.id}/retry`,
        method:"POST",cookies,headers:{"x-csrf-token":csrf},payload:{attempts}});
      expect((await retry(2)).statusCode).toBe(409);
      expect((await retry(0)).statusCode).toBe(400);
      expect(await runManagedOnce(db,config,backendId,send)).toBe("IDLE");
      expect(bulkDel).toEqual([]);
      const due = () => db.syncJob.update({where,data:{availableAt:new Date(0)}});
      await due();
      if (scenario === "upgrade") {
        // A superseded assignment must not advertise a retry or a recovery check.
        const assignmentKey = {id:assignment.id};
        await db.backendUser.update({where:assignmentKey,data:{version:2}});
        expect(await listed()).toMatchObject({retryCandidate:false,recoveryCheckAt:null});
        expect((await retry(1)).statusCode).toBe(409);
        let probes = 0;
        expect(await runManagedOnce(db,config,backendId,async (url, init)=>{
          probes++;
          return send(url,init);
        })).toBe("IDLE");
        expect(probes).toBe(0);
        await db.backendUser.update({where:assignmentKey,data:{version:1}});
        await due();
        const original = identity.email;
        await db.vpnDevice.update({where:{id:device.id},data:{backendResourceId:"replaced"}});
        expect(await listed()).toMatchObject({retryCandidate:false,recoveryCheckAt:null});
        await db.vpnDevice.update({where:{id:device.id},data:{backendResourceId:original}});
      }
      if (scenario === "refused") {
        // Discovery succeeds but the version changes before the actual write.
        let probes = 0;
        const changed: typeof send = (url, init) =>
          String(url).endsWith("server/status") && ++probes > 1 ? upgraded(url, init) : send(url, init);
        expect(await runManagedOnce(db,config,backendId,changed)).toBe("UNSUPPORTED");
        const again = await db.syncJob.findUniqueOrThrow({where});
        expect(again.attempts).toBe(2);
        expect(again.availableAt.getTime()).toBeGreaterThan(Date.now()+290000);
        expect(await runManagedOnce(db,config,backendId,send)).toBe("IDLE");
        expect(bulkDel).toEqual([]);
        await due();
      }
      if (scenario === "race") {
        // During discovery two admins confirm the same attempt, then another worker wins.
        let winner: string | undefined;
        const race: typeof send = async (url, init) => {
          if (String(url).endsWith("server/status") && !winner) {
            const responses = await Promise.all([retry(1),retry(1)]);
            expect(responses.map(r=>r.statusCode).sort()).toEqual([200,409]);
            winner = await runManagedOnce(db,config,backendId,send);
          }
          return send(url,init);
        };
        expect(await runManagedOnce(db,config,backendId,race)).toBe("IDLE");
        expect(winner).toBe("DONE");
        expect(await db.syncJob.findUniqueOrThrow({where})).toMatchObject({attempts:2,status:"DONE"});
        expect(await db.auditEvent.count({where:{backendId,targetType:"job",targetId:String(refused.id),
          action:{in:["admin.job.retry","worker.recovery"]}}})).toBe(1);
      }
    } else if (scenario.startsWith("auth")) {
      const denied = async () => new Response(null,{status:Number(scenario.slice(4))});
      expect(await runManagedOnce(db,config,backendId,denied)).toBe("FAILED");
      const job = await db.syncJob.findUniqueOrThrow({where:{idempotencyKey:`suspend:${assignment.id}:1:${device.id}`}});
      expect(job).toMatchObject({attempts:1,lastError:"PANEL_AUTH_REQUIRED"});
      expect(await runManagedOnce(db,config,backendId,send)).toBe("IDLE");
      expect(clients).toHaveLength(1);
      const retry = await local.inject({url:`/api/admin/jobs/${job.id}/retry`,method:"POST",cookies,headers:{"x-csrf-token":csrf}});
      expect(retry.statusCode).toBe(200);
    } else if (scenario !== "normal") {
      const where = {idempotencyKey:`suspend:${assignment.id}:1:${device.id}`};
      await db.syncJob.update({where,data:{attempts:4}});
      const offline=async()=>{throw Error("offline")};
      expect(await runManagedOnce(db,config,backendId,offline)).toBe("FAILED");
      const job=await db.syncJob.findUniqueOrThrow({where});
      const auth={cookies,headers:{"x-csrf-token":csrf}};
      const list=await local.inject({url:"/api/admin/jobs?status=FAILED",...auth});
      expect(list.json().jobs.find((j:{id:number})=>j.id===job.id)).toMatchObject({retryCandidate:true,lastError:"PANEL_OFFLINE"});
      if(scenario==="admin") {
        const req={method:"POST" as const,url:"/api/admin/jobs/retry-failed",payload:{jobs:[{id:job.id,attempts:job.attempts}]}};
        expect((await local.inject({...req,cookies})).statusCode).toBe(403);
        const oc={[config.cookieName]:(await seedUser("bulk-op","OPERATOR")).sessionId};
        const token=(await local.inject({url:"/api/me",cookies:oc})).json().csrfToken;
        expect((await local.inject({...req,cookies:oc,headers:{"x-csrf-token":token}})).statusCode).toBe(403);
        // An unexpected database failure on one item must not hide what happened to the others.
        await db.$executeRawUnsafe(`CREATE FUNCTION fail_retry() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'private detail'; END $$ LANGUAGE plpgsql`);
        await db.$executeRawUnsafe(`CREATE TRIGGER fail_retry BEFORE UPDATE ON "SyncJob" FOR EACH ROW WHEN (OLD.id = ${job.id}) EXECUTE FUNCTION fail_retry()`);
        try {
          const partial = await local.inject({...req,...auth,payload:{jobs:[{id:job.id,attempts:job.attempts},{id:2147483647,attempts:1}]}});
          expect(partial.json()).toEqual({queued:0,skipped:1,failed:1,skippedIds:[2147483647],failedIds:[job.id]});
          expect(partial.body).not.toContain("private detail");
        } finally {
          await db.$executeRawUnsafe(`DROP TRIGGER fail_retry ON "SyncJob"`);
          await db.$executeRawUnsafe(`DROP FUNCTION fail_retry()`);
        }
        const many = (length:number) => ({...req,...auth,payload:{jobs:Array.from({length},(_,i)=>({id:2147480000+i,attempts:1}))}});
        expect((await local.inject(many(200))).json()).toMatchObject({queued:0,skipped:200,failed:0});
        expect((await local.inject(many(201))).statusCode).toBe(400);
        const both=await Promise.all([1,2].map(()=>local.inject({...req,...auth})));
        expect(both.map(v=>v.json().queued).sort()).toEqual([0,1]);
        const single = () => local.inject({url:`/api/admin/jobs/${job.id}/retry`,method:"POST",...auth});
        expect((await single()).statusCode).toBe(409);
        // Simulate process death after the authorized retry claim.
        await db.syncJob.update({where,data:{status:"RUNNING",startedAt:new Date(0),attempts:6}});
        expect(await runManagedOnce(db,config,backendId,send)).toBe("FAILED");
        expect((await db.syncJob.findUniqueOrThrow({where})).lastError).toBe("LEASE_EXHAUSTED");
        expect((await single()).statusCode).toBe(200);
      } else {
        await db.syncJob.update({where,data:{availableAt:new Date(0)}});
        const stuck = runManagedOnce(db, config, backendId, () => new Promise<Response>(()=>{}));
        expect(await Promise.race([stuck,new Promise(resolve=>setTimeout(()=>resolve("hung"),12000))])).not.toBe("hung");
        await db.syncJob.update({where,data:{availableAt:new Date(0)}});
        await runManagedOnce(db,config,backendId,offline);
        expect((await db.syncJob.findUniqueOrThrow({where})).attempts).toBe(5);
        await db.syncJob.update({where,data:{availableAt:new Date(0)}});
        const noop:typeof send = (url,init) => String(url).endsWith("clients/bulkDel")
          ? Promise.resolve(Response.json({success:false})) : send(url,init);
        expect(await runManagedOnce(db,config,backendId,noop)).toBe("FAILED");
        const failed = await db.syncJob.findUniqueOrThrow({where});
        expect(failed).toMatchObject({attempts:6,lastError:"REVOKE_PENDING"});
        expect(failed.availableAt.getTime()).toBeGreaterThan(Date.now()+290000);
        await db.syncJob.update({where,data:{availableAt:new Date(0)}});
      }
    }
    expect(await runManagedOnce(db, config, backendId, send)).toBe(scenario === "race" ? "IDLE" : "DONE");
        expect(await db.syncJob.findUniqueOrThrow({where:{id:legacy.id}})).toMatchObject({status:"PENDING",attempts:0});
    expect(bulkDel).toEqual([{ emails: [identity.email], keepTraffic: false }]);
    expect(clients).toEqual([]);
    expect(await db.syncJob.count({ where: { userId, backendId, status: "DONE" } })).toBe(1);
    expect((await db.vpnDevice.findUniqueOrThrow({ where: { id: device.id } })).confirmedStatus).toBe("disabled");
  } finally { await local.close(); }
});

it.each(["block", "race", "rotate", "remove", "failed", "first", "denied", "offline", "stale"])("managed xui provision lifecycle: %s", async (scenario) => {
  const { config, clients, bulkDel, send: panel } = xuiDeleteLab(`issue_${scenario}`);
  const send = async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (u.endsWith("clients/add")) {
      clients.push(JSON.parse(String(init?.body)).client);
      return Response.json({ success: true, obj: null });
    }
    if (u.includes("sub.invalid/links/")) {
      const client = clients.find((c) => c.subId === u.split("/").pop())!;
      return new Response(Buffer.from(`vless://${client.id}@vpn.invalid:443?security=tls#dev`).toString("base64"));
    }
    return panel(url, init);
  };
  const local = await buildApp({ config, db, logger: pino({ level: "silent" }), oidc: fakeOidc(), xuiFetch: send });
  try {
    const adminSession = (await seedUser(`issue-admin-${scenario}`, "ADMIN")).sessionId;
    const cookies = { [config.cookieName]: adminSession };
    const csrf = (await local.inject({ url: "/api/me", cookies })).json().csrfToken;
    const saved = await local.inject({
      url: "/api/admin/xui", method: "POST", cookies, headers: { "x-csrf-token": csrf },
      payload: { name: crypto.randomUUID(), profile: `issue_${scenario}`, inboundId: 9, provider: "default", group: "vpn-users", limit: 2, enabled: true },
    });
    expect(saved.statusCode).toBe(200);
    const { id: backendId, revision } = saved.json();
    const { userId, sessionId } = await seedUser(`issue-target-${scenario}`, "USER");
    if (["first", "denied", "offline", "stale"].includes(scenario)) {
      await db.user.update({ where: { id: userId }, data: { status: "PROVISIONING" } });
    }
    await db.userGroup.create({ data: { userId, groupId: (await db.group.upsert({ where: { providerId_name: { providerId: ISSUER, name: "vpn-users" } }, create: { providerId: ISSUER, name: "vpn-users" }, update: {} })).id } });
    const assignment = await db.backendUser.create({ data: { userId, backendId, desiredStatus: "enabled" } });
    const device = await db.vpnDevice.create({ data: { userId, backendId, protocol: "VLESS", policy: "xui-slot:dev", title: "Laptop", desiredStatus: "requested" } });
    await db.syncJob.create({ data: { userId, backendId, action: "provision", idempotencyKey: `provision:${assignment.id}:${assignment.version}:${device.id}`, payloadJson: { assignmentId: assignment.id, version: assignment.version, revision, deviceId: device.id } } });
    const { runManagedOnce } = await import("../../src/workers/managed-xui.js");
    if (scenario === "denied") {
      await db.user.update({ where: { id: userId }, data: { adminBlocked: true } });
      expect(await runManagedOnce(db, config, backendId, send)).toBe("SUPERSEDED");
      expect(clients).toHaveLength(0);
      return;
    }
    if (scenario === "stale") {
      await db.syncJob.updateMany({ where: { userId, backendId, action: "provision" },
        data: { status: "SUPERSEDED", lastError: "STALE_INTENT", attempts: 1, completedAt: new Date() } });
      const owner = { [config.cookieName]: sessionId };
      const token = (await local.inject({ url: "/api/me", cookies: owner })).json().csrfToken;
      const cancel = () => local.inject({ method: "DELETE", url: `/api/me/devices/${device.id}`,
        cookies: owner, headers: { "x-csrf-token": token } });
      await db.vpnDevice.update({ where: { id: device.id }, data: { backendResourceId: "possible-remote" } });
      expect((await cancel()).statusCode).toBe(404);
      await db.vpnDevice.update({ where: { id: device.id }, data: { backendResourceId: null } });
      expect((await cancel()).statusCode).toBe(204);
      expect(await db.syncJob.count({ where: { userId, backendId, status: "SUPERSEDED" } })).toBe(1);
      return;
    }
    if (scenario === "offline") {
      const attempt = await runManagedOnce(db, config, backendId, (url, init) =>
        String(url).includes("sub.invalid/links/") ? Promise.reject(new Error("offline")) : send(url, init));
      expect(attempt).toBe("FAILED");
      expect(clients).toHaveLength(1);
      expect((await db.user.findUniqueOrThrow({ where: { id: userId } })).status).toBe("PROVISIONING");
      const before = await local.inject({ url: "/api/me/subscriptions", cookies: { [config.cookieName]: sessionId } });
      expect(before.json().devices[0].available).toBe(false);
      return;
    }
    expect(await runManagedOnce(db, config, backendId, send)).toBe("DONE");
    expect(clients).toHaveLength(1);
    expect((await db.user.findUniqueOrThrow({ where: { id: userId } })).status).toBe("ACTIVE");
    const issued = await db.vpnDevice.findUniqueOrThrow({ where: { id: device.id } });
    expect(issued.backendResourceId).toBe(clients[0]!.email);
    expect(issued.confirmedStatus).toBe("enabled");
    expect(issued.subscriptionCiphertext).toMatch(/^v2\.[\w-]{16}\.[\w-]+\.[\w-]{22}$/);
    expect(await db.syncJob.count({ where: { userId, backendId, status: "DONE", action: "provision" } })).toBe(1);
    const ownerCookies = { [config.cookieName]: sessionId };
    const list = await local.inject({ url: "/api/me/subscriptions", cookies: ownerCookies });
    expect(list.json().devices).toEqual([{ id: device.id, title: "Laptop", protocol: "VLESS", available: true }]);
    const ownerCsrf = (await local.inject({ url: "/api/me", cookies: ownerCookies })).json().csrfToken;
    const reveal = await local.inject({ url: `/api/me/subscriptions/${device.id}/reveal`, method: "POST", cookies: ownerCookies, headers: { "x-csrf-token": ownerCsrf } });
    expect(reveal.statusCode).toBe(200);
    expect(reveal.json().url).toMatch(/^https:\/\/sub\.invalid\/links\//);
    if (scenario === "first") return;
    const url = "/api/me/xui-devices";
    const owner = { cookies: ownerCookies, headers: { "x-csrf-token": ownerCsrf } };
    const reserve = (title: string) => local.inject({
      url, method: "POST", ...owner, payload: { backendId, title },
    });
    const second = await reserve("Phone");
    expect(second.statusCode).toBe(201);
    const phone = second.json().id;
    expect((await reserve("Tablet")).statusCode).toBe(409);
    let cancellation: number | undefined;
    const duringAdd: typeof send = async (target, init) => {
      if (String(target).endsWith("clients/add")) {
        cancellation = (await local.inject({
          url: `${url}/${phone}`, method: "DELETE", ...owner,
        })).statusCode;
      }
      return send(target, init);
    };
    const tick = () => runManagedOnce(db, config, backendId, send);
    if (scenario === "failed") {
      const failed = await runManagedOnce(db, config, backendId, async (target, init) => {
        const response = await send(target, init);
        return String(target).endsWith("clients/add") ? new Response(null, { status: 403 }) : response;
      });
      expect(failed).toBe("FAILED");
      expect(clients).toHaveLength(2);
      expect((await local.inject({ url: `${url}/${phone}/remove`, method: "POST", ...owner })).statusCode).toBe(202);
      expect(await tick()).toBe("DONE");
      expect(clients).toHaveLength(1);
      expect((await reserve("Tablet")).statusCode).toBe(201);
      return;
    }
    if (scenario === "race") {
      let concurrent = "";
      const result = await runManagedOnce(db, config, backendId, async (target, init) => {
        if (String(target).endsWith("clients/add")) {
          const block = await local.inject({ url: `/api/admin/users/${userId}/block`, method: "POST",
            cookies, headers: { "x-csrf-token": csrf } });
          expect(block.statusCode).toBe(200);
          expect(await tick()).toBe("DONE"); // existing laptop
          concurrent = await tick(); // cannot confirm absence before add returns
        }
        return send(target, init);
      });
      expect(concurrent).toBe("IDLE");
      expect(result).toBe("SUPERSEDED");
      expect(clients).toHaveLength(1);
      expect(await tick()).toBe("DONE");
      expect(clients).toHaveLength(0);
      return;
    }
    const outcome = await runManagedOnce(db, config, backendId, duringAdd);
    expect(cancellation).toBe(409);
    expect(outcome).toBe("DONE");
    expect(clients).toHaveLength(2);
    expect(clients[1]!.id).not.toBe(clients[0]!.id);
    const subscriptions = await local.inject({ url: "/api/me/subscriptions", cookies: ownerCookies });
    expect(subscriptions.json().devices).toHaveLength(2);
    for (const [index, id] of [device.id, phone].entries()) {
      const link = await local.inject({ url: `/api/me/subscriptions/${id}/reveal`, method: "POST", ...owner });
      expect(link.statusCode).toBe(200);
      expect(link.json().url).toBe("https://sub.invalid/links/" + clients[index]!.subId);
    }
    const emails = clients.map((c) => c.email);
    expect(await tick()).toBe("IDLE");
    if (scenario !== "block") {
      const action = `${url}/${phone}/${scenario}`;
      const submit = () => local.inject({ url: action, method: "POST", ...owner });
      expect((await local.inject({ url: action, method: "POST", cookies: ownerCookies })).statusCode).toBe(403);
      const old = clients[1]!.id;
      expect((await submit()).statusCode).toBe(202);
      expect((await submit()).statusCode).not.toBe(202);
      if (scenario === "remove") {
        const source = await db.syncJob.findFirstOrThrow({where:{backendId,userId,action:"suspend"}});
        const where={id:source.id};
        await db.syncJob.update({where,data:{attempts:4}});
        expect(await runManagedOnce(db,config,backendId,async()=>{throw Error("offline")})).toBe("FAILED");
        const issued = async () => (await local.inject({url,...owner})).json().panels.find((p:{backendId:number})=>p.backendId===backendId).issued;
        expect(await issued()).toContainEqual(expect.objectContaining({id:phone,pending:true,revocationError:"PANEL_OFFLINE"}));
        const retry=()=>local.inject({url:`/api/admin/jobs/${source.id}/retry`,method:"POST",cookies,headers:{"x-csrf-token":csrf}});
        await db.syncJob.update({where,data:{lastError:"PANEL_REMOVED_UNVERIFIED"}});
        expect((await retry()).statusCode).toBe(409);
        expect(await issued()).toContainEqual(expect.objectContaining({id:phone,revocationError:"PANEL_REMOVED_UNVERIFIED"}));
        await db.syncJob.update({where,data:{lastError:"REVOKE_PENDING"}});
        await db.vpnDevice.update({where:{id:phone},data:{desiredStatus:"enabled"}});
        expect((await retry()).statusCode).toBe(409);
        await db.vpnDevice.update({where:{id:phone},data:{desiredStatus:"remove"}});
        expect((await retry()).json()).toEqual({sourceId:source.id,jobId:source.id});
        expect((await db.syncJob.findUniqueOrThrow({where})).attempts).toBe(5);
      }
      expect((await local.inject({ url: `/api/me/subscriptions/${phone}/reveal`, method: "POST", ...owner })).statusCode).not.toBe(200);
      if (scenario === "remove") {
        // The panel was upgraded before the portal learned its version.
        await db.syncJob.updateMany({where:{backendId,userId,action:"suspend"},data:{status:"UNSUPPORTED",
          lastError:"BACKEND_UNSUPPORTED",completedAt:new Date(),availableAt:new Date(0)}});
      }
      expect(await tick()).toBe("DONE");
      expect(clients.map(c => c.email)).toEqual([emails[0]]);
      if (scenario === "rotate") {
        expect(await tick()).toBe("DONE");
        expect(clients).toHaveLength(2);
        expect(clients[1]!.id).not.toBe(old);
        const list = (await local.inject({ url: "/api/me/subscriptions", cookies: ownerCookies })).json();
        expect(list.devices.find((d: {title:string}) => d.title === "Phone")).toMatchObject({available:true});
      } else expect((await reserve("Tablet")).statusCode).toBe(201);
      return;
    }
    const blocked = await local.inject({
      url: `/api/admin/users/${userId}/block`, method: "POST", cookies,
      headers: { "x-csrf-token": csrf },
    });
    expect(blocked.statusCode).toBe(200);
    expect(await tick()).toBe("DONE");
    expect(clients).toHaveLength(1);
    expect(await tick()).toBe("DONE");
    expect(await tick()).toBe("IDLE");
    expect(clients).toHaveLength(0);
    expect(bulkDel).toEqual(emails.map((email) => ({ emails: [email], keepTraffic: false })));
    expect(await db.vpnDevice.count({ where: { userId, backendId, confirmedStatus: "disabled" } })).toBe(2);
  } finally { await local.close(); }
});

it("backfills one usable config on a new panel only for existing eligible members", async()=>{
  const {config,clients,send:panel}=xuiDeleteLab("backfill");
  const send:typeof fetch=async (url,init)=>{
    if(String(url).endsWith("clients/add")){
      clients.push(JSON.parse(String(init?.body)).client);
      return Response.json({success:true,obj:null});
    }
    if(String(url).includes("sub.invalid/links/")){
      const client=clients.find(c=>c.subId===String(url).split("/").pop())!;
      return new Response(Buffer.from(`vless://${client.id}@vpn.invalid:443#dev`).toString("base64"));
    }
    return panel(url,init);
  };
  const local=await buildApp({config,db,logger:pino({level:"silent"}),oidc:fakeOidc(),xuiFetch:send});
  try {
    const admin=await seedUser("auto-admin","ADMIN");
    const cookies={[config.cookieName]:admin.sessionId};
    const csrf=(await local.inject({url:"/api/me",cookies})).json().csrfToken;
    const group={providerId:ISSUER,name:"vpn-users"};
    const {id:groupId}=await db.group.upsert({where:{providerId_name:group},create:group,update:{}});
    async function add(name:string){
      const u=await seedUser(name,"USER");
      await db.userGroup.create({data:{userId:u.userId,groupId}});
      return u;
    }
    const owner=await add("auto-owner");
    const blocked=await add("auto-blocked");
    await db.user.update({where:{id:blocked.userId},data:{adminBlocked:true}});
    const outsider=await seedUser("auto-outside","USER");
    const saved=await local.inject({url:"/api/admin/xui",method:"POST",cookies,headers:{"x-csrf-token":csrf},
      payload:{name:"Auto",profile:"backfill",inboundId:9,provider:"default",group:group.name,limit:2,enabled:true}});
    expect(saved.statusCode).toBe(200);
    const backendId=saved.json().id;
    const late=await add("auto-late");
    const {runManagedOnce}=await import("../../src/workers/managed-xui.js");
    const tick=()=>runManagedOnce(db,config,backendId,send);
    await Promise.all([tick(),tick()]);
    for(let i=0;i<20;i++){
      if(await db.vpnDevice.count({where:{backendId,userId:owner.userId,confirmedStatus:"enabled"}}))break;
      await tick();
    }
    await tick();
    expect(await db.vpnDevice.count({where:{backendId,userId:owner.userId,confirmedStatus:"enabled"}})).toBe(1);
    expect(await db.backendUser.count({where:{backendId,userId:{in:[blocked.userId,outsider.userId,late.userId,admin.userId]}}})).toBe(0);
    const list=await local.inject({url:"/api/me/subscriptions",cookies:{[config.cookieName]:owner.sessionId}});
    expect(list.json().devices.some((d:{available:boolean})=>d.available)).toBe(true);
    expect(await db.syncJob.count({where:{backendId,userId:owner.userId,action:"provision"}})).toBe(1);
  } finally {await local.close();}
});

it("resumes panel rollout across batches and never recreates a cancelled slot",async()=>{
  const {local,config,admin,url,payload,auth}=await xuiLab("batchrollout");
  try {
    const group={providerId:ISSUER,name:"vpn-users"};
    const {id:groupId}=await db.group.upsert({where:{providerId_name:group},create:group,update:{}});
    const owners=[];
    for(let i=0;i<18;i++){
      const u=await seedUser(`batch-owner-${i}`,"USER");
      await db.userGroup.create({data:{userId:u.userId,groupId}});
      owners.push(u);
    }
    const saved=await local.inject({url,method:"POST",payload,...admin});
    expect(saved.statusCode).toBe(200);
    const backendId=saved.json().id;
    const read=()=>db.backend.findUniqueOrThrow({where:{id:backendId}});
    const {backfillPanel}=await import("../../src/services/xui-policy.js");
    const stale=await read();
    const first=owners[0]!;
    await db.backendUser.create({data:{userId:first.userId,backendId,desiredStatus:"disabled"}});
    for(let i=0;i<20;i++){
      const b=await read();
      if(!Object.hasOwn(b.capabilitiesJson as object,"backfill"))break;
      await backfillPanel(db,config,b);
    }
    expect(await db.vpnDevice.count({where:{backendId}})).toBe(17);
    expect(await db.vpnDevice.count({where:{backendId,userId:first.userId}})).toBe(0);
    const owner=owners[1]!;
    const device=await db.vpnDevice.findFirstOrThrow({where:{backendId,userId:owner.userId}});
    const cancelled=await local.inject({url:`/api/me/devices/${device.id}`,method:"DELETE",...await auth(owner.sessionId)});
    expect(cancelled.statusCode).toBe(204);
    await backfillPanel(db,config,stale);
    expect(await db.vpnDevice.count({where:{backendId,userId:owner.userId}})).toBe(0);
  } finally {await local.close();}
});

it("managed xui restricts changes to ADMIN, pins network targets, and safely disables offline", async () => {
  const { local, calls, admin, payload, auth, url } = await xuiLab();
  try {
    const op = await auth((await seedUser("lab-op", "OPERATOR")).sessionId);
    expect((await local.inject({ url, ...op })).statusCode).toBe(403);
    expect(
      (
        await local.inject({
          url,
          method: "POST",
          payload,
          cookies: admin.cookies,
        })
      ).statusCode,
    ).toBe(403);
    const save = (data: object) =>
      local.inject({ url, ...admin, method: "POST", payload: data });
    expect(
      (await save({ ...payload, base: "https://other.invalid" })).statusCode,
    ).toBe(400);
    expect((await save({ ...payload, mode: "best-effort" })).statusCode).toBe(
      400,
    );
    expect(calls).toHaveLength(0);
    const probe = await local.inject({
      url: url + "/probe",
      method: "POST",
      ...admin,
      payload: { profile: "office" },
    });
    expect(probe.json().inbounds).toEqual([{ id: 9, port: 443 }]);
    expect((await save({ ...payload, inboundId: 10 })).statusCode).toBe(400);
    const saved = await save(payload);
    expect(saved.statusCode).toBe(200);
    const { id, revision } = saved.json();
    const updated = await save({
      ...payload,
      id,
      revision,
      name: "Lab updated",
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().revision).not.toEqual(revision);
    const list = await local.inject({ url, ...admin });
    expect(list.json().panels).toContainEqual({
      ...payload,
      removalBlocked: "enabled",
      name: "Lab updated",
      id,
      revision: updated.json().revision,
    });
    expect(list.body + probe.body + saved.body).not.toMatch(
      /sensitive-token|private|links|abababab/,
    );
    const n = calls.length;
    expect(
      (
        await save({
          ...payload,
          name: "Lab updated",
          id,
          revision: updated.json().revision,
          enabled: false,
        })
      ).statusCode,
    ).toBe(200);
    expect(calls.length).toBe(n);
    expect(
      (await save({ ...payload, id, revision, enabled: false })).statusCode,
    ).toBe(409);
  } finally {
    await local.close();
  }
});

it("explicit assignment checks policy again and creates the membership without issuing a client", async () => {
  const { local, config, admin, auth, url, payload, calls } = await xuiLab("manual");
  try {
    const saved = await local.inject({ url, method: "POST", payload, ...admin });
    expect(saved.statusCode).toBe(200);
    const { id: backendId, revision } = saved.json();
    const before = calls.length;
    const { userId } = await seedUser("explicit-target", "USER");
    const op = await auth((await seedUser("explicit-operator", "OPERATOR")).sessionId);
    const path = `/api/admin/panels/assignments/${userId}`;
    const body = { backendId, revision };
    const post = (data = body, session = admin) =>
      local.inject({ url: path, method: "POST", payload: data, ...session });
    const list = () => local.inject({ url: path, ...admin });
    expect((await list()).json()).toEqual({ panels: [] });
    expect((await post()).statusCode).toBe(409);
    const group = { providerId: ISSUER, name: "vpn-users" };
    const { id: groupId } = await db.group.upsert({ where: { providerId_name: group }, create: group, update: {} });
    await db.userGroup.create({ data: { userId, groupId } });
    expect((await list()).json()).toEqual({ panels: [{ backendId, revision, name: payload.name, group: group.name }] });
    expect((await local.inject({ url: `${url}/assignments/${userId}`, ...admin })).json()).toEqual((await list()).json());
    expect((await local.inject({ url: path, ...op })).statusCode).toBe(403);
    expect((await post(body, op)).statusCode).toBe(403);
    expect((await local.inject({ url: path, method: "POST", payload: body, cookies: admin.cookies })).statusCode).toBe(403);
    expect((await post({ backendId, revision: crypto.randomUUID() })).statusCode).toBe(409);
    const where = { userId, backendId };
    await db.user.update({ where: { id: userId }, data: { adminBlocked: true } });
    expect((await post()).statusCode).toBe(409);
    expect(await db.backendUser.count({ where })).toBe(0);
    await db.user.update({ where: { id: userId }, data: { adminBlocked: false } });
    const results = await Promise.all([post(), post()]);
    expect(results.map(r => r.statusCode).sort()).toEqual([200, 409]);
    expect(results.find(r => r.statusCode === 200)!.json()).toEqual({ userId, backendId, jobsEnqueued: 0 });
    expect((await list()).json()).toEqual({ panels: [] });
    expect(await db.syncJob.count({ where: { ...where, action: "provision" } })).toBe(0);
    expect(await db.auditEvent.count({ where: { backendId, actorType: "admin", targetId: String(userId), action: "xui.assignment.requested" } })).toBe(1);
    const { runManagedOnce } = await import("../../src/workers/managed-xui.js");
    expect(await runManagedOnce(db, config, backendId)).toBe("IDLE");
    await db.backendUser.updateMany({ where, data: { desiredStatus: "disabled" } });
    expect((await post()).statusCode).toBe(409);
    expect(await db.backendUser.count({ where: { ...where, desiredStatus: "disabled" } })).toBe(1);
    const row = await db.backendUser.update({where:{userId_backendId:where},data:{version:1}});
    const restore = {...body,restoreVersion:1};
    const device = await db.vpnDevice.create({data:{...where,title:"Old",protocol:"VLESS",backendResourceId:"old",confirmedStatus:"disabled",subscriptionCiphertext:"old"}});
    expect((await list()).json()).toEqual({panels:[]});
    const job = await db.syncJob.create({data:{...where,action:"suspend",idempotencyKey:`suspend:${row.id}:1:${device.id}`,
      payloadJson:{assignmentId:row.id,version:1,deviceId:device.id}}});
    expect((await list()).json()).toEqual({panels:[]});
    await db.syncJob.update({where:{id:job.id},data:{status:"DONE",completedAt:new Date()}});
    expect((await list()).json().panels).toMatchObject([restore]);
    expect((await post()).statusCode).toBe(409);
    expect((await post({...restore,restoreVersion:2})).statusCode).toBe(409);
    expect((await post(restore,op)).statusCode).toBe(403);
    const restored = await Promise.all([post(restore),post(restore)]);
    expect(restored.map(x=>x.statusCode).sort()).toEqual([200,409]);
    expect(await db.backendUser.findUnique({where:{id:row.id}})).toMatchObject({version:2,desiredStatus:"enabled",confirmedStatus:null});
    expect(await db.vpnDevice.count({where})).toBe(0);
    expect(await db.syncJob.count({where})).toBe(1);
    expect(await db.auditEvent.count({where:{backendId,action:"xui.assignment.restored"}})).toBe(1);
    expect(calls).toHaveLength(before);
  } finally { await local.close(); }
});

it("batch holds reject self, privileged targets, stale and repeated decisions", async () => {
  const { local, admin, auth } = await xuiLab("holds");
  try {
    const self = (await local.inject({url:"/api/me", ...admin})).json().user.id;
    const op = await seedUser("holds-op", "OPERATOR");
    const operator = await auth(op.sessionId);
    const { userId } = await seedUser("holds-target", "USER");
    const version = async (id:number) => (await db.user.findUniqueOrThrow({where:{id}})).updatedAt.toISOString();
    const change = (id:number, action:string, expectedUpdatedAt?:string, session=admin) => local.inject({
      url:`/api/admin/users/${id}/${action}`, method:"POST", ...session,
      ...(expectedUpdatedAt ? {payload:{expectedUpdatedAt}} : {}),
    });
    expect((await change(self,"block")).statusCode).toBe(403);
    expect((await change(op.userId,"block",await version(op.userId))).statusCode).toBe(403);
    const original = await version(userId);
    expect((await change(userId,"block",original,operator)).statusCode).toBe(200);
    expect((await change(userId,"block",original)).statusCode).toBe(409);
    expect((await change(userId,"unblock",original)).statusCode).toBe(409);
    expect(await db.session.count({where:{userId}})).toBe(0);
    expect((await change(userId,"unblock",await version(userId))).json()).toMatchObject({status:"DISABLED",jobsEnqueued:0});
    expect(await db.auditEvent.count({where:{targetType:"user", targetId:String(userId),action:"admin.user.block"}})).toBe(1);
    expect(await db.syncJob.count({where:{userId,action:"resume"}})).toBe(0);
  } finally { await local.close(); }
});

it("job retry rechecks policy and allows one successor for exhausted resync only", async () => {
  const { local, config, admin, auth, url, payload } = await xuiLab("retry");
  try {
    const { userId } = await seedUser("retry-owner", "USER");
    const group = {providerId:ISSUER,name:"vpn-users"};
    const {id:groupId} = await db.group.upsert({where:{providerId_name:group},create:group,update:{}});
    await db.userGroup.create({data:{userId,groupId}});
    const saved = await local.inject({url,method:"POST",payload,...admin});
    const backendId = saved.json().id;
    const backend = await db.backend.findUniqueOrThrow({where:{id:backendId}});
    const where = {userId,backendId};
    const externalResourceId = "portal-" + "ae".repeat(16);
    const entry = await db.backendUser.create({data:{...where,externalResourceId,confirmedStatus:"enabled",lastSyncedAt:new Date()}});
    await db.vpnDevice.create({data:{...where,protocol:"VLESS",title:"test",backendResourceId:externalResourceId,confirmedStatus:"enabled"}});
    const sync = await local.inject({url:`/api/admin/users/${userId}/resync`,method:"POST",...admin,
      headers:{...admin.headers,"idempotency-key":crypto.randomUUID()}});
    expect(sync.json().jobsEnqueued).toBe(1);
    const source = await db.syncJob.findFirstOrThrow({where});
    const path = `/api/admin/jobs/${source.id}/retry`;
    const retry = () => local.inject({url:path,method:"POST",...admin});
    expect((await retry()).statusCode).toBe(409);
    const {runXuiRefresh} = await import("../../src/workers/xui.js");
    for (let attempt=1; attempt<=5; attempt++) {
      await db.syncJob.update({where:{id:source.id},data:{availableAt:new Date(0)}});
      expect(await runXuiRefresh(db,backend,config,async()=>{throw new Error("offline");})).toBe(attempt===5?"FAILED":"PENDING");
    }
    const op = await auth((await seedUser("retry-op","OPERATOR")).sessionId);
    expect((await local.inject({url:path,method:"POST",...op})).statusCode).toBe(403);
    expect((await local.inject({url:path,method:"POST",cookies:admin.cookies})).statusCode).toBe(403);
    const list = async () => (await local.inject({url:"/api/admin/jobs?status=FAILED",...admin})).json().jobs.find((j:{id:number})=>j.id===source.id);
    expect(await list()).toMatchObject({retryCandidate:true,maxAttempts:5});
    for (const data of [{kind:"unregistered"}, {enabled:false}, {credentialsRef:"changed"}]) {
      await db.backend.update({where:{id:backendId},data});
      expect(await list()).toMatchObject({retryCandidate:false});
      expect((await retry()).statusCode).toBe(409);
      await db.backend.update({where:{id:backendId},data:{kind:backend.kind,enabled:true,credentialsRef:backend.credentialsRef}});
    }
    await db.user.update({where:{id:userId},data:{adminBlocked:true}});
    expect((await retry()).statusCode).toBe(409);
    await db.user.update({where:{id:userId},data:{adminBlocked:false}});
    await db.backendUser.update({where:{id:entry.id},data:{version:1}});
    expect((await retry()).statusCode).toBe(409);
    await db.backendUser.update({where:{id:entry.id},data:{version:entry.version}});
    expect((await Promise.all([retry(),retry()])).map(r=>r.statusCode).sort()).toEqual([200,409]);
    expect(await list()).toMatchObject({retryCandidate:false,attempts:5});
    expect(await db.syncJob.count({where:{...where,status:"PENDING",attempts:0,action:"resync"}})).toBe(1);
    expect(await db.auditEvent.count({where:{action:"admin.job.retry",targetId:String(source.id)}})).toBe(1);
    await db.syncJob.updateMany({where:{...where,status:"PENDING"},data:{status:"UNSUPPORTED"}});
    expect((await retry()).statusCode).toBe(409);
  } finally { await local.close(); }
});

it("managed xui login assigns once and never issues a client until a device is reserved", async () => {
  const { local, config, calls, admin, payload, auth, url } =
    await xuiLab("branch");
  try {
    const saved = await local.inject({
      url,
      method: "POST",
      payload,
      ...admin,
    });
    expect(saved.statusCode).toBe(200);
    const backendId = saved.json().id;
    const before = calls.length;
    async function login() {
      const begin = await local.inject({ url: "/auth/login" });
      const flow = begin.cookies.find((c) => c.name === "portal_flow")!;
      const res = await local.inject({
        url: "/auth/callback?code=allow-sec013&state=state-http-test",
        cookies: { portal_flow: flow.value },
      });
      expect(res.statusCode).toBe(302);
      return auth(res.cookies.find((c) => c.name === config.cookieName)!.value);
    }
    const owner = await login();
    const userId = (await local.inject({ url: "/api/me", ...owner })).json()
      .user.id;
    const where = { backendId, userId };
    expect(await db.backendUser.count({ where })).toBe(1);
    const { runManagedOnce } = await import("../../src/workers/managed-xui.js");
    const tick = () => runManagedOnce(db, config, backendId);
    // Assignment no longer enqueues a provision job (ADR-0008: per device).
    expect(await tick()).toBe("IDLE");
    expect(await tick()).toBe("IDLE");
    const devices = "/api/me/devices";
    const catalog = await local.inject({url:devices,...owner});
    expect(catalog.statusCode).toBe(200);
    expect(catalog.json().panels[0].backendId).toBe(backendId);
    expect(catalog.json().panels[0]).not.toHaveProperty("policy");
    expect((await local.inject({url:"/api/me/xui-devices",...owner})).json()).toEqual(catalog.json());
    const create = (title: string) =>
      local.inject({
        url: devices,
        method: "POST",
        ...owner,
        payload: { backendId, title },
      });
    expect(
      (
        await local.inject({
          url: devices,
          method: "POST",
          cookies: owner.cookies,
          payload: { backendId, title: "A" },
        })
      ).statusCode,
    ).toBe(403);
    const first = await create("Laptop");
    expect(first.statusCode).toBe(201);
    const id = first.json().id;
    const contenders = await Promise.all([create("Tablet"), create("Phone")]);
    expect(contenders.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(
      (await local.inject({ url: devices, ...owner })).json().panels[0].devices,
    ).toHaveLength(2);
    const remove = { url: devices + "/" + id, method: "DELETE" as const };
    expect(
      (await local.inject({ ...remove, ...(await login()) })).statusCode,
    ).toBe(404);
    expect((await local.inject({ ...remove, ...owner })).statusCode).toBe(204);
    expect(await db.syncJob.count({ where: {
      ...where, action: "provision", status: "SUPERSEDED", attempts: 0,
      payloadJson: { path: ["deviceId"], equals: id },
    } })).toBe(1);
    // A previous attempt may have reached the panel despite a lost response.
    const other = contenders.find((r) => r.statusCode === 201)!.json().id;
    await db.syncJob.updateMany({
      where: { ...where, action: "provision", status: "PENDING" }, data: { attempts: 1 },
    });
    expect((await local.inject({ ...remove, url: `${devices}/${other}`, ...owner })).statusCode).toBe(409);
    expect(await db.vpnDevice.count({ where })).toBe(1);
    expect(
      (
        await local.inject({
          url: `/api/admin/users/${userId}/block`,
          method: "POST",
          ...admin,
        })
      ).statusCode,
    ).toBe(200);
    // ADR-0008: with no issued device, block supersedes the pending provision
    // and enqueues no suspend job, so the worker has nothing to claim.
    expect(await tick()).toBe("IDLE");
    expect((await create("Blocked")).statusCode).toBe(401);
    expect(
      await db.syncJob.count({ where: { ...where, status: "DONE" } }),
    ).toBe(0);
    expect(calls).toHaveLength(before);
  } finally {
    await local.close();
  }
});

it("managed xui worker polls only opted-in instances and stops on abort", async () => {
  const { local, config, admin, url, payload } = await xuiLab("poller");
  try {
    const saved = await local.inject({
      url,
      method: "POST",
      payload,
      ...admin,
    });
    const id = saved.json().id;
    expect(id).toBeTypeOf("number");
    const { watchManaged } = await import("../../src/workers/managed-xui.js");
    const stop = new AbortController();
    const seen: number[] = [];
    await watchManaged(db, config, stop.signal, (backendId, status) => {
      seen.push(backendId);
      stop.abort();
      expect(status).toBe("IDLE");
    });
    expect(seen).toEqual([id]);
  } finally {
    await local.close();
  }
});

});

it('C3 security caps only new sessions and serializes policy changes', async () => {
  const url = '/api/admin/security';
  const {userId, sessionId} = await seedUser('security-admin','ADMIN');
  const cookies = {[cfg.cookieName]: sessionId};
  const headers = {'x-csrf-token': (await app.inject({url:'/api/me',cookies})).json().csrfToken};
  const read = () => app.inject({url,cookies});
  const post = (payload:object) => app.inject({method:'POST',url,cookies,headers,payload});
  expect((await read()).statusCode).toBe(200);
  expect((await read()).json()).toMatchObject({revision:0,limitSeconds:null,serverSeconds:3600,effectiveSeconds:3600});
  expect((await app.inject({url})).statusCode).toBe(401);
  for (const role of ['OPERATOR','USER'] as const) {
    const other = {[cfg.cookieName]:(await seedUser('security-'+role,role)).sessionId};
    expect((await app.inject({url,cookies:other})).statusCode).toBe(403);
    expect((await app.inject({url,method:'POST',cookies:other,payload:{revision:0,limitSeconds:900}})).statusCode).toBe(403);
  }
  const payload = {revision:0,limitSeconds:900};
  expect((await app.inject({method:'POST',url,cookies,payload})).statusCode).toBe(403);
  for (const limitSeconds of [0,899,900.5,3601,'900']) expect((await post({revision:0,limitSeconds})).statusCode).toBe(400);
  expect((await post({...payload,cookieSecure:false})).statusCode).toBe(400);
  const expiry = async () => (await db.session.findUniqueOrThrow({where:{id:sessionId}})).expiresAt;
  const original = await expiry();
  const writes = await Promise.all([post(payload),post(payload)]);
  expect(writes.map(x=>x.statusCode).sort()).toEqual([200,409]);
  expect((await read()).json()).toMatchObject({revision:1,effectiveSeconds:900});
  expect(await expiry()).toEqual(original);
  const remaining = async (ttl:number) => +(await createSession(db,userId,ttl)).expiresAt - Date.now();
  expect(await remaining(3600)).toBeLessThanOrEqual(900000);
  expect(await remaining(300)).toBeLessThanOrEqual(300000);
  expect((await post({revision:1,limitSeconds:null})).statusCode).toBe(200);
  expect(await remaining(3600)).toBeGreaterThan(3500000);
  expect((await post(payload)).statusCode).toBe(409);
  expect(await db.auditEvent.count({where:{action:'security.update'}})).toBe(2);
});

it('C3 branding publication serializes competing admins, rejects unsafe input and resets without ABA',async()=>{
 const url='/api/admin/branding';
 const read=()=>app.inject({url:'/api/branding'});
 const start=await read();expect(start.statusCode).toBe(200);
 expect(start.json()).toEqual({revision:0,settings:null});
 const credentials=async(role:'USER'|'OPERATOR'|'ADMIN')=>{
 const cookies={[cfg.cookieName]:(await seedUser(crypto.randomUUID(),role)).sessionId};
 return {cookies,headers:{'x-csrf-token':(await app.inject({url:'/api/me',cookies})).json().csrfToken}};
 };
 const admin=await credentials('ADMIN');
 const settings={productName:'Demo Office',organizationName:'IT',light:'#006e61',dark:'#69ddc2',setupNotes:{ru:'Тест',en:'Demo only'},supportUrl:'https://help.example.org/',instructionsUrl:''};
 const payload={revision:0,settings};const post={method:'POST' as const,url,payload};
 expect((await app.inject(post)).statusCode).toBe(401);
 for(const role of ['USER','OPERATOR'] as const)expect((await app.inject({...post,...await credentials(role)})).statusCode).toBe(403);
 expect((await app.inject({...post,cookies:admin.cookies})).statusCode).toBe(403);
 const write=(settings:object|null,revision=0)=>app.inject({...post,...admin,payload:{settings,revision}});
 for(const bad of [{token:'hidden'},{productName:'<iframe>'},{supportUrl:'https://u:***@example.org/'},{instructionsUrl:'javascript:void(0)'},{light:'#ffffff'},{setupNotes:{ru:'<script>',en:''}}])expect((await write({...settings,...bad})).statusCode).toBe(400);
 const responses=await Promise.all([write(settings),write(settings)]);
 expect(responses.map(r=>r.statusCode).sort()).toEqual([200,409]);
 const saved=await read();expect(saved.headers['cache-control']).toContain('no-store');
 expect(saved.json()).toEqual({revision:1,settings});
 expect((await write(null,1)).statusCode).toBe(200);
 expect((await write(settings)).statusCode).toBe(409);
 expect((await read()).json()).toEqual({revision:2,settings:null});
 const events=await db.auditEvent.findMany({where:{action:{startsWith:'branding.'}}});
 expect(events).toHaveLength(2);expect(JSON.stringify(events)).not.toContain('Demo Office');
});

it('C3 accepts bounded RGBA assets atomically and never logs pixels', async()=>{
  const cookies = {[cfg.cookieName]:(await seedUser('art-admin','ADMIN')).sessionId};
  const headers = {'x-csrf-token':(await app.inject({url:'/api/me',cookies})).json().csrfToken};
  const read = async()=> (await app.inject({url:'/api/branding'})).json();
  const {revision} = await read();
  const settings = {productName:'Demo',organizationName:'',light:'#006e61',dark:'#69ddc2',setupNotes:{ru:'',en:''},supportUrl:'',instructionsUrl:'',
    logoRgba:Buffer.alloc(128*128*4,127).toString('base64'),iconRgba:Buffer.alloc(32*32*4,55).toString('base64')};
  const post = (value:object|null,rev=revision)=>app.inject({method:'POST',url:'/api/admin/branding',cookies,headers,payload:{revision:rev,settings:value}});
  for(const logoRgba of ['data:image/svg+xml,<svg/>','https://bad.invalid/logo.png',settings.iconRgba,settings.logoRgba+'=', '!' + settings.logoRgba.slice(1)])
    expect((await post({...settings,logoRgba})).statusCode).toBe(400);
  expect((await post(settings)).statusCode).toBe(200);
  expect(await read()).toEqual({revision:revision+1,settings});
  expect((await post(null)).statusCode).toBe(409);
  const audit=await db.auditEvent.findMany({where:{action:'branding.publish'}});
  expect(JSON.stringify(audit)).not.toContain(settings.logoRgba.slice(0,40));
  expect((await post(null,revision+1)).statusCode).toBe(200);
  expect((await read()).settings).toBeNull();
});

it("portal admin grant survives login and revokes sessions on both transitions", async () => {
  const admin = await seedUser("grant-admin", "ADMIN");
  const target = await seedUser("grant-target", "USER");
  const op = await seedUser("grant-op", "OPERATOR");
  const auth = async (sessionId: string) => {
    const cookies = { [cfg.cookieName]: sessionId };
    return { cookies, headers: { "x-csrf-token": (await app.inject({url:"/api/me", cookies})).json().csrfToken } };
  };
  const a = await auth(admin.sessionId);
  const id = target.userId;
  const url = `/api/admin/users/${id}`;
  const detail = async () => (await app.inject({url,...a})).json();
  const payload = {grant:true, expectedUpdatedAt:(await detail()).updatedAt};
  const post = {method:"POST" as const,url:url+"/admin-rights",payload};
  for (const who of [target,op]) expect((await app.inject({...post,...await auth(who.sessionId)})).statusCode).toBe(403);
  expect((await app.inject({...post,cookies:a.cookies})).statusCode).toBe(403);
  for (const who of [admin,await seedUser("idp-admin","ADMIN")]) {
    expect((await app.inject({...post,...a,url:`/api/admin/users/${who.userId}/admin-rights`})).statusCode).toBe(403);
  }
  const results = await Promise.all([1,2].map(()=>app.inject({...post,...a})));
  expect(results.map(r=>r.statusCode).sort()).toEqual([200,409]);
  expect(await db.session.count({where:{userId:id}})).toBe(0);
  const {findOrCreateUser} = await import("../../src/services/identity.js");
  const login = await findOrCreateUser(db,{issuer:ISSUER,subject:"grant-target",displayName:"Test",groups:["vpn-users"],active:true,groupsComplete:true},
    {allowedGroups:["vpn-users"],roleMap:{"vpn-users":"OPERATOR"},revision:policyRevision(cfg)});
  expect(login.role).toBe("ADMIN");
  const promoted = await auth((await createSession(db,id,600)).id);
  expect((await app.inject({url:"/api/me",...promoted})).json().user.role).toBe("ADMIN");
  const user = await detail();
  expect(user).toMatchObject({manualAdmin:true,role:"ADMIN",baseRole:"OPERATOR"});
  const revoke = {...post,payload:{grant:false,expectedUpdatedAt:user.updatedAt}};
  expect((await app.inject({...revoke,...promoted})).statusCode).toBe(403);
  expect((await app.inject({...revoke,...a})).statusCode).toBe(200);
  expect(await detail()).toMatchObject({role:"OPERATOR",manualAdmin:false});
  expect((await app.inject({url:"/api/me",...promoted})).statusCode).toBe(401);
  expect((await app.inject({...post,...a})).statusCode).toBe(409);
  expect(await db.auditEvent.count({where:{targetId:String(id),action:{in:["admin.user.grant","admin.user.revoke"]}}})).toBe(2);
});
