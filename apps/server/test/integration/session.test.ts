import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import {
  createSession,
  getSession,
  destroySession,
  logoutSession,
  purgeExpiredSessions,
} from "../../src/services/session.js";

import { testDatabaseUrl } from "../database.js";

const DATABASE_URL = testDatabaseUrl(process.env);

const db = new PrismaClient({ datasourceUrl: DATABASE_URL });

async function makeUser(subject: string): Promise<number> {
  const user = await db.user.create({
    data: {
      issuer: "https://idp.example.test",
      subject,
      identities: {create:{issuer:"https://idp.example.test",subject}},
      displayName: "Session Tester",
      role: "USER",
      status: "PROVISIONING",
      enabledByPolicy: true,
    },
  });
  return user.id;
}

beforeAll(() => db.$connect());
afterAll(() => db.$disconnect());

describe("sessions — DB-backed, TTL-enforced", () => {
  it("creates a session with a uuid id and 64-char hex csrf token, loads it back", async () => {
    const userId = await makeUser("sub-session-1");
    const session = await createSession(db, userId, 3600);
    expect(session.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(session.csrfToken).toMatch(/^[0-9a-f]{64}$/);

    const loaded = await getSession(db, session.id);
    expect(loaded).not.toBeNull();
    expect(loaded!.userId).toBe(userId);
    expect(loaded!.csrfToken).toBe(session.csrfToken);
    expect(loaded!.role).toBe("USER");
  });

  it("getSession(undefined) is null", async () => {
    expect(await getSession(db, undefined)).toBeNull();
  });

  it("expired sessions are not returned and are purged on access", async () => {
    const userId = await makeUser("sub-session-2");
    const session = await createSession(db, userId, -60); // already expired
    expect(await getSession(db, session.id)).toBeNull();
    expect(await db.session.count({ where: { id: session.id } })).toBe(0);
  });

  it("destroySession removes the session", async () => {
    const userId = await makeUser("sub-session-3");
    const session = await createSession(db, userId, 3600);
    await destroySession(db, session.id);
    expect(await getSession(db, session.id)).toBeNull();
  });

  it("purgeExpiredSessions removes only expired rows", async () => {
    const userId = await makeUser("sub-session-4");
    await createSession(db, userId, -10);
    await createSession(db, userId, 3600);
    const purged = await purgeExpiredSessions(db);
    expect(purged).toBeGreaterThanOrEqual(1);
    const remaining = await db.session.count({ where: { userId } });
    expect(remaining).toBe(1);
  });
});

describe("sessions — policy & block enforcement (SEC-002)", () => {
  it("getSession returns null after the user is disabled by policy", async () => {
    const userId = await makeUser("sub-session-policy");
    const session = await createSession(db, userId, 3600);
    await db.user.update({ where: { id: userId }, data: { enabledByPolicy: false } });
    expect(await getSession(db, session.id)).toBeNull();
  });

  it("getSession returns null for an adminBlocked user", async () => {
    const userId = await makeUser("sub-session-blocked");
    const session = await createSession(db, userId, 3600);
    await db.user.update({ where: { id: userId }, data: { adminBlocked: true } });
    expect(await getSession(db, session.id)).toBeNull();
  });

  const revokedStatuses = ["DISABLED", "BLOCKED", "REVOKE_PENDING", "FAILED"] as const;
  for (const status of revokedStatuses) {
    it(`getSession returns null when user status is ${status}`, async () => {
      const userId = await makeUser(`sub-session-status-${status}`);
      const session = await createSession(db, userId, 3600);
      await db.user.update({ where: { id: userId }, data: { status } });
      expect(await getSession(db, session.id)).toBeNull();
    });
  }

  it("createSession rejects a user already denied by policy", async () => {
    const userId = await makeUser("sub-session-deny-create");
    await db.user.update({ where: { id: userId }, data: { enabledByPolicy: false } });
    await expect(createSession(db, userId, 3600)).rejects.toThrow();
  });

  it("createSession rejects an adminBlocked user", async () => {
    const userId = await makeUser("sub-session-blocked-create");
    await db.user.update({ where: { id: userId }, data: { adminBlocked: true } });
    await expect(createSession(db, userId, 3600)).rejects.toThrow();
  });
});

describe("sessions — logout serialization & denial audit (REVIEW-003)", () => {
  it("audits exactly one denial when the alternate confirmation is stale", async () => {
    const user = await db.user.create({ data: {
      issuer: "https://audit.example.test", subject: "stale-confirm",
      identities: { create: [
        { issuer: "https://audit.example.test", subject: "stale-confirm" },
        { issuer: "https://other.example.test", subject: "stale-confirm", directoryObjectId: "other-object" },
      ] },
      displayName: "Session Tester", role: "USER", status: "PROVISIONING", enabledByPolicy: true,
      policyRevision: "r1", lastSeenAt: new Date(Date.now() - 7200 * 1000),
    } });
    // Fresh ACTIVE evidence on both identities so the denial is caused
    // only by the stale primary confirmation.
    await db.externalIdentity.updateMany({ where: { userId: user.id }, data: {
      directoryStatus: "ACTIVE", checkedAt: new Date(), validUntil: new Date(Date.now() + 900_000),
    } });
    const before = await db.auditEvent.count({ where: { action: "auth.login.denied", actorId: String(user.id) } });
    await expect(createSession(db, user.id, 600, {
      revision: "r1", sourceRevision: "r2", created: false, matchedGroup: null,
      alternate: { issuer: "https://other.example.test", subject: "stale-confirm", directoryObjectId: "other-object" },
    })).rejects.toThrow();
    expect(await db.session.count({ where: { userId: user.id } })).toBe(0);
    expect(await db.auditEvent.count({ where: { action: "auth.login.denied", actorId: String(user.id) } })).toBe(before + 1);
  });

  it("logout serializes behind an in-flight owner lock and audits once", async () => {
    const userId = await makeUser("sub-session-logout-lock");
    const session = await createSession(db, userId, 3600);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const blocker = db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
      await gate;
    });
    await new Promise(resolve => setTimeout(resolve, 100)); // blocker owns the lock
    const started = Date.now();
    const logout = logoutSession(db, session.id, userId);
    await new Promise(resolve => setTimeout(resolve, 100)); // logout must still be waiting
    release();
    await blocker;
    expect(await logout).toBe(true);
    // Order 1: the owner-locked writer commits first — logout waited.
    expect(Date.now() - started).toBeGreaterThanOrEqual(90);
    expect(await db.session.count({ where: { id: session.id } })).toBe(0);
    expect(await db.auditEvent.count({ where: { action: "auth.logout", actorId: String(userId) } })).toBe(1);
    // Order 2: logout already committed — a repeat is a no-op, no second audit.
    expect(await logoutSession(db, session.id, userId)).toBe(false);
    expect(await db.auditEvent.count({ where: { action: "auth.logout", actorId: String(userId) } })).toBe(1);
  });
});