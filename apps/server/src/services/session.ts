import { randomUUID, randomBytes, timingSafeEqual } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

export interface CreatedSession {
  id: string;
  csrfToken: string;
  expiresAt: Date;
}

export async function createSession(
  db: PrismaClient,
  userId: number,
  ttlSeconds: number,
): Promise<CreatedSession> {
  const id = randomUUID();
  const csrfToken = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
  await db.session.create({
    data: { id, userId, csrfToken, expiresAt },
  });
  return { id, csrfToken, expiresAt };
}

export interface LoadedSession {
  sessionId: string;
  csrfToken: string;
  expiresAt: Date;
  userId: number;
  displayName: string;
  email: string | null;
  role: string;
  status: string;
}

export async function getSession(
  db: PrismaClient,
  sessionId: string | undefined,
): Promise<LoadedSession | null> {
  if (!sessionId) return null;
  const row = await db.session.findUnique({
    where: { id: sessionId },
    include: { user: true },
  });
  if (row === null) return null;
  if (row.expiresAt.getTime() <= Date.now()) {
    await db.session.deleteMany({ where: { id: sessionId } });
    return null;
  }
  return {
    sessionId: row.id,
    csrfToken: row.csrfToken,
    expiresAt: row.expiresAt,
    userId: row.user.id,
    displayName: row.user.displayName,
    email: row.user.email,
    role: row.user.role,
    status: row.user.status,
  };
}

export async function destroySession(
  db: PrismaClient,
  sessionId: string,
): Promise<void> {
  await db.session.deleteMany({ where: { id: sessionId } });
}

export async function purgeExpiredSessions(db: PrismaClient): Promise<number> {
  const result = await db.session.deleteMany({
    where: { expiresAt: { lte: new Date() } },
  });
  return result.count;
}

/** Constant-time CSRF token comparison (length-safe). */
export function csrfMatches(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}