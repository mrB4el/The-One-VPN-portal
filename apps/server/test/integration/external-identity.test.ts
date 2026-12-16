import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import { findOrCreateUser } from "../../src/services/identity.js";
import type { ClaimsView } from "../../src/types.js";

import { testDatabaseUrl } from "../database.js";

const DATABASE_URL = testDatabaseUrl(process.env);

const db = new PrismaClient({ datasourceUrl: DATABASE_URL });

const ISSUER = "https://idp.example.test";
const OTHER_ISSUER = "https://other-idp.example.test";

const OPTS = { allowedGroups: ["vpn-users"], roleMap: {} };

function claims(overrides: Partial<ClaimsView> = {}): ClaimsView {
  return {
    issuer: ISSUER,
    subject: "ext-sub-default",
    displayName: "Ivan Petrov",
    email: "ivan@example.test",
    groups: ["vpn-users", "devs"],
    groupsComplete: true,
    active: true,
    ...overrides,
  };
}

beforeAll(() => db.$connect());
afterAll(() => db.$disconnect());

describe("db.externalIdentity — issuer+subject mapping (§6, §12)", () => {
  it("findOrCreateUser creates the mapping with directoryObjectId NULL", async () => {
    const subject = `ext-identity-create-${Date.now()}`;
    const outcome = await findOrCreateUser(db, claims({ subject }), OPTS);
    expect(outcome.created).toBe(true);

    const mapping = await db.externalIdentity.findFirst({
      where: { issuer: ISSUER, subject },
    });
    expect(mapping).not.toBeNull();
    expect(mapping?.userId).toBe(outcome.userId);
    expect(mapping?.directoryObjectId).toBeNull();
  });

  it("directoryObjectId comes from claims.externalId, not from subject", async () => {
    const subject = `ext-identity-external-${Date.now()}`;
    const outcome = await findOrCreateUser(db, claims({ subject, externalId: "dir-abc-123" }), OPTS);
    expect(outcome.created).toBe(true);

    const mapping = await db.externalIdentity.findFirst({
      where: { issuer: ISSUER, subject },
    });
    expect(mapping?.userId).toBe(outcome.userId);
    expect(mapping?.directoryObjectId).toBe("dir-abc-123");
    // The subject string must not leak into directoryObjectId.
    expect(mapping?.directoryObjectId).not.toBe(subject);
  });

  it("concurrent refresh of the same issuer+subject never duplicates", async () => {
    const subject = `ext-identity-race-${Date.now()}`;
    const rows = await Promise.all(
      Array.from({ length: 5 }, () => findOrCreateUser(db, claims({ subject }), OPTS)),
    );

    expect(new Set(rows.map((r) => r.userId)).size).toBe(1);
    expect(rows.filter((r) => r.created)).toHaveLength(1);

    const mappings = await db.externalIdentity.findMany({ where: { issuer: ISSUER, subject } });
    expect(mappings).toHaveLength(1);
  });

  it("same email/name/subject under different issuers are separate users", async () => {
    const subject = `ext-identity-multi-${Date.now()}`;
    const a = await findOrCreateUser(db, claims({ subject }), OPTS);
    const b = await findOrCreateUser(
      db,
      claims({ subject, issuer: OTHER_ISSUER }),
      OPTS,
    );

    expect(a.created).toBe(true);
    expect(b.created).toBe(true);
    expect(b.userId).not.toBe(a.userId);

    const aMap = await db.externalIdentity.findFirst({ where: { issuer: ISSUER, subject } });
    const bMap = await db.externalIdentity.findFirst({ where: { issuer: OTHER_ISSUER, subject } });
    expect(aMap?.userId).toBe(a.userId);
    expect(bMap?.userId).toBe(b.userId);
    // Identity is (issuer, subject): both mappings coexist under the unique constraint.
    expect(aMap?.userId).not.toBe(bMap?.userId);
  });

  it("directoryObjectId is preserved when a later login omits externalId", async () => {
    const subject = `ext-identity-preserve-${Date.now()}`;
    const first = await findOrCreateUser(db, claims({ subject, externalId: "dir-persist-1" }), OPTS);
    expect(first.created).toBe(true);

    const second = await findOrCreateUser(db, claims({ subject }), OPTS);
    expect(second.created).toBe(false);
    expect(second.userId).toBe(first.userId);

    const mapping = await db.externalIdentity.findFirst({ where: { issuer: ISSUER, subject } });
    expect(mapping?.userId).toBe(first.userId);
    expect(mapping?.directoryObjectId).toBe("dir-persist-1");
  });

  it("a changed email does not change the mapping owner", async () => {
    const subject = `ext-identity-email-${Date.now()}`;
    const first = await findOrCreateUser(db, claims({ subject }), OPTS);

    const second = await findOrCreateUser(
      db,
      claims({ subject, email: "changed@example.test", displayName: "Ivan P." }),
      OPTS,
    );
    expect(second.created).toBe(false);
    expect(second.userId).toBe(first.userId);

    const mapping = await db.externalIdentity.findFirst({ where: { issuer: ISSUER, subject } });
    expect(mapping?.userId).toBe(first.userId);

    const user = await db.user.findUniqueOrThrow({ where: { id: first.userId } });
    expect(user.email).toBe("changed@example.test");

    const mappings = await db.externalIdentity.findMany({ where: { subject } });
    expect(mappings).toHaveLength(1);
  });
});

it("allows first directory binding, then rejects silent reassignment", async () => {
  const subject = "ext-stable-directory";
  const {userId} = await findOrCreateUser(db,claims({subject}),OPTS);
  await findOrCreateUser(db,claims({subject,externalId:"dir-original"}),OPTS);
  await expect(findOrCreateUser(db,claims({subject,externalId:"dir-other"}),OPTS))
    .rejects.toMatchObject({code:"CONFLICT"});
  const user = await db.user.findUniqueOrThrow({where:{id:userId},include:{identities:true}});
  expect(user.externalId).toBe("dir-original");
  expect(user.identities).toMatchObject([{directoryObjectId:"dir-original"}]);
});

it("refuses an unmapped legacy account instead of creating or adopting it", async () => {
  const subject = "ext-orphan";
  const user = await db.user.create({data:{issuer:ISSUER,subject,displayName:"unchanged",adminBlocked:true}});
  await expect(findOrCreateUser(db,claims({subject}),OPTS)).rejects.toMatchObject({code:"CONFLICT"});
  expect(await db.user.findUniqueOrThrow({where:{id:user.id}})).toMatchObject({adminBlocked:true,displayName:"unchanged"});
});

it("does not refresh another owner through an inconsistent mapping", async () => {
  const subject = "ext-mismatched";
  const a = await findOrCreateUser(db,claims({subject}),OPTS);
  const b = await findOrCreateUser(db,claims({subject:"ext-owner",issuer:OTHER_ISSUER}),OPTS);
  const where = {issuer_subject:{issuer:ISSUER,subject}};
  await db.externalIdentity.update({where,data:{userId:b.userId}});
  try {
    await expect(findOrCreateUser(db,claims({subject,displayName:"wrong"}),OPTS)).rejects.toMatchObject({code:"CONFLICT"});
    expect(await db.user.count({where:{id:{in:[a.userId,b.userId]},displayName:"wrong"}})).toBe(0);
  } finally { await db.externalIdentity.update({where,data:{userId:a.userId}}); }
});

it("rolls back the user and audit if mapping creation fails", async () => {
  const subject = "ext-insert-rollback";
  await db.$executeRaw`ALTER TABLE "ExternalIdentity" ADD CONSTRAINT test_mapping CHECK(subject <> 'ext-insert-rollback')`;
  try {
    const count = () => db.auditEvent.count({where:{action:"user.created"}});
    const before = await count();
    await expect(findOrCreateUser(db,claims({subject}),OPTS)).rejects.toThrow();
    expect(await db.user.count({where:{subject}})).toBe(0);
    expect(await count()).toBe(before);
  } finally { await db.$executeRaw`ALTER TABLE "ExternalIdentity" DROP CONSTRAINT test_mapping`; }
});
