import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import {
  createSession,
  getSession,
  destroySession,
  purgeExpiredSessions,
} from "../../src/services/session.js";

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://portal:***@127.0.0.1:5432/portal?schema=public";

const db = new PrismaClient({ datasourceUrl: DATABASE_URL });

async function makeUser(subject: string): Promise<number> {
  const user = await db.user.create({
    data: {
      issuer: "https://idp.example.test",
      subject,
      displayName: "Session Tester",
      role: "USER",
      status: "PROVISIONING",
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