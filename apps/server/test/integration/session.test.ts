import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import {
  createSession,
  getSession,
  destroySession,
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