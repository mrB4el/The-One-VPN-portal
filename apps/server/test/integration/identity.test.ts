import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import { findOrCreateUser } from "../../src/services/identity.js";
import { createSession, getSession } from "../../src/services/session.js";
import type { ClaimsView } from "../../src/types.js";

import { testDatabaseUrl } from "../database.js";

const DATABASE_URL = testDatabaseUrl(process.env);

const db = new PrismaClient({ datasourceUrl: DATABASE_URL });

const ISSUER = "https://idp.example.test";

function claims(overrides: Partial<ClaimsView> = {}): ClaimsView {
  return {
    issuer: ISSUER,
    subject: "sub-default",
    displayName: "Ivan Petrov",
    email: "ivan@example.test",
    groups: ["vpn-users", "devs"],
    groupsComplete: true,
    active: true,
    ...overrides,
  };
}

const OPTS = { allowedGroups: ["vpn-users"], roleMap: {} };

beforeAll(() => db.$connect());
afterAll(() => db.$disconnect());

describe("findOrCreateUser — identity is issuer+subject (§6, §12)", () => {
  it("creates the user on first login and syncs groups", async () => {
    const outcome = await findOrCreateUser(db, claims({ subject: "sub-create-1" }), OPTS);
    expect(outcome.created).toBe(true);
    expect(outcome.decision.allowed).toBe(true);
    expect(outcome.decision.matchedGroup).toBe("vpn-users");
    expect(outcome.role).toBe("USER");

    const user = await db.user.findUniqueOrThrow({ where: { id: outcome.userId } });
    expect(user.status).toBe("PROVISIONING");
    expect(user.enabledByPolicy).toBe(true);
    expect(user.email).toBe("ivan@example.test");

    const memberships = await db.userGroup.findMany({
      where: { userId: user.id },
      include: { group: true },
    });
    expect(memberships.map((m) => m.group.name).sort()).toEqual(["devs", "vpn-users"]);

    const audit = await db.auditEvent.findFirst({
      where: { action: "user.created", targetId: String(user.id) },
    });
    expect(audit).not.toBeNull();
    expect(audit?.success).toBe(true);
  });

  it("re-login updates display attributes but never duplicates", async () => {
    const first = await findOrCreateUser(db, claims({ subject: "sub-relogin-1" }), OPTS);
    const second = await findOrCreateUser(
      db,
      claims({ subject: "sub-relogin-1", email: "new@example.test", displayName: "Ivan P." }),
      OPTS,
    );
    expect(second.created).toBe(false);
    expect(second.userId).toBe(first.userId);

    const user = await db.user.findUniqueOrThrow({ where: { id: first.userId } });
    expect(user.email).toBe("new@example.test");

    const count = await db.user.count({ where: { issuer: ISSUER, subject: "sub-relogin-1" } });
    expect(count).toBe(1);
  });

  it("group memberships are not duplicated on re-login", async () => {
    const first = await findOrCreateUser(
      db,
      claims({ subject: "sub-groups-1", groups: ["vpn-users"] }),
      OPTS,
    );
    await findOrCreateUser(
      db,
      claims({ subject: "sub-groups-1", groups: ["vpn-users", "devs"] }),
      OPTS,
    );
    const memberships = await db.userGroup.findMany({
      where: { userId: first.userId },
      include: { group: true },
    });
    expect(memberships).toHaveLength(2);
  });

  it("denies users without an allowed group and disables them", async () => {
    const outcome = await findOrCreateUser(
      db,
      claims({ subject: "sub-deny-1", groups: ["devs"] }),
      OPTS,
    );
    expect(outcome.created).toBe(true);
    expect(outcome.decision.allowed).toBe(false);
    expect(outcome.decision.reason).toBe("NO_VPN_GROUP");

    const user = await db.user.findUniqueOrThrow({ where: { id: outcome.userId } });
    expect(user.status).toBe("DISABLED");
    expect(user.enabledByPolicy).toBe(false);
    expect(user.disabledReason).toBe("NO_VPN_GROUP");
  });

  it("denies inactive identities", async () => {
    const outcome = await findOrCreateUser(
      db,
      claims({ subject: "sub-inactive-1", active: false }),
      OPTS,
    );
    expect(outcome.decision.allowed).toBe(false);
    expect(outcome.decision.reason).toBe("IDENTITY_INACTIVE");

    const user = await db.user.findUniqueOrThrow({ where: { id: outcome.userId } });
    expect(user.status).toBe("DISABLED");
  });

  it("admin block is sticky: IdP re-login cannot un-block (§13)", async () => {
    const first = await findOrCreateUser(db, claims({ subject: "sub-block-1" }), OPTS);
    await db.user.update({ where: { id: first.userId }, data: { adminBlocked: true } });

    const again = await findOrCreateUser(
      db,
      claims({ subject: "sub-block-1", groups: ["vpn-users", "devs"] }),
      OPTS,
    );
    expect(again.created).toBe(false);
    expect(again.decision.allowed).toBe(false);
    expect(again.decision.reason).toBe("LOCALLY_BLOCKED");

    const user = await db.user.findUniqueOrThrow({ where: { id: first.userId } });
    expect(user.status).toBe("BLOCKED");
    expect(user.disabledReason).toBe("admin.block");
  });

  it("same subject under a different issuer is a different user", async () => {
    const a = await findOrCreateUser(db, claims({ subject: "sub-multi-issuer" }), OPTS);
    const b = await findOrCreateUser(
      db,
      claims({ subject: "sub-multi-issuer", issuer: "https://other-idp.example.test" }),
      OPTS,
    );
    expect(a.created).toBe(true);
    expect(b.created).toBe(true);
    expect(b.userId).not.toBe(a.userId);
  });

  it("GROUP_ROLE_MAP upgrades the portal role on login", async () => {
    const outcome = await findOrCreateUser(
      db,
      claims({ subject: "sub-role-1", groups: ["vpn-users", "admins"] }),
      { allowedGroups: ["vpn-users"], roleMap: { admins: "ADMIN" } },
    );
    expect(outcome.role).toBe("ADMIN");
    expect(outcome.decision.allowed).toBe(true);

    const user = await db.user.findUniqueOrThrow({ where: { id: outcome.userId } });
    expect(user.role).toBe("ADMIN");
  });
});

describe("findOrCreateUser — revocation deletes sessions immediately (SEC-002)", () => {
  async function seedAllowedUser(subject: string): Promise<number> {
    const outcome = await findOrCreateUser(db, claims({ subject }), OPTS);
    expect(outcome.decision.allowed).toBe(true);
    return outcome.userId;
  }

  it("an existing allowed user losing its allowed group has all sessions deleted", async () => {
    const userId = await seedAllowedUser("sub-revoke-groups");
    const s1 = await createSession(db, userId, 3600);
    const s2 = await createSession(db, userId, 3600);
    expect(await getSession(db, s1.id)).not.toBeNull();

    const outcome = await findOrCreateUser(
      db,
      claims({ subject: "sub-revoke-groups", groups: ["devs"] }),
      OPTS,
    );
    expect(outcome.created).toBe(false);
    expect(outcome.decision.allowed).toBe(false);

    expect(await db.session.count({ where: { userId } })).toBe(0);
    expect(await getSession(db, s1.id)).toBeNull();
    expect(await getSession(db, s2.id)).toBeNull();
  });

  it("an existing allowed user becoming inactive has all sessions deleted", async () => {
    const userId = await seedAllowedUser("sub-revoke-inactive");
    const backend = await db.backend.create({ data: {
      name: "inactive", kind: "test", baseUrl: "https://inactive.invalid", credentialsRef: "test", enabled: false,
    } });
    await db.backendUser.create({ data: { userId, backendId: backend.id, confirmedStatus: "enabled" } });
    const s1 = await createSession(db, userId, 3600);
    expect(await getSession(db, s1.id)).not.toBeNull();

    const outcome = await findOrCreateUser(
      db,
      claims({ subject: "sub-revoke-inactive", active: false }),
      OPTS,
    );
    expect(await db.syncJob.findFirst({ where: { userId } })).toMatchObject({
      action: "suspend", status: "PENDING", backendId: backend.id,
    });
    expect(await db.backendUser.findFirst({ where: { userId } })).toMatchObject({
      desiredStatus: "disabled", confirmedStatus: "enabled", version: 1,
    });
    expect(outcome.created).toBe(false);
    expect(outcome.decision.allowed).toBe(false);

    expect(await db.session.count({ where: { userId } })).toBe(0);
    expect(await getSession(db, s1.id)).toBeNull();
  });
});

describe("findOrCreateUser — group snapshot is authoritative (SEC-003)", () => {
  async function seedAllowedUser(subject: string): Promise<number> {
    const outcome = await findOrCreateUser(db, claims({ subject }), OPTS);
    expect(outcome.decision.allowed).toBe(true);
    return outcome.userId;
  }

  async function groupNames(userId: number): Promise<string[]> {
    const memberships = await db.userGroup.findMany({
      where: { userId },
      include: { group: true },
    });
    return memberships.map((m) => m.group.name).sort();
  }

  it("full membership snapshot replaces stale memberships", async () => {
    const userId = await seedAllowedUser("sub-snapshot-1");

    const second = await findOrCreateUser(
      db,
      claims({ subject: "sub-snapshot-1", groups: ["vpn-users"] }),
      OPTS,
    );
    expect(second.created).toBe(false);
    expect(second.decision.allowed).toBe(true);

    expect(await groupNames(userId)).toEqual(["vpn-users"]);
  });

  it("duplicate groups in one snapshot are harmless", async () => {
    const userId = await seedAllowedUser("sub-snapshot-dupes");

    await findOrCreateUser(
      db,
      claims({ subject: "sub-snapshot-dupes", groups: ["vpn-users", "vpn-users", "devs"] }),
      OPTS,
    );

    expect(await groupNames(userId)).toEqual(["devs", "vpn-users"]);
    const userGroupRows = await db.userGroup.count({ where: { userId } });
    expect(userGroupRows).toBe(2);
  });

  it("empty snapshot clears issuer memberships but preserves other provider and other users", async () => {
    const userId = await seedAllowedUser("sub-snapshot-empty");

    // Membership from a different provider on the same user (not reachable via findOrCreateUser).
    const otherProviderId = "https://other-idp.example.test";
    const otherGroup = await db.group.create({
      data: { providerId: otherProviderId, name: "ext-users", purpose: null },
    });
    await db.userGroup.create({ data: { userId, groupId: otherGroup.id } });

    // A different user (same issuer, different subject) keeps its memberships.
    const otherUserId = await seedAllowedUser("sub-snapshot-empty-other");

    const outcome = await findOrCreateUser(
      db,
      claims({ subject: "sub-snapshot-empty", groups: [] }),
      OPTS,
    );
    expect(outcome.created).toBe(false);
    expect(outcome.decision.allowed).toBe(false);

    // Only the other-provider membership survives on this user.
    expect(await groupNames(userId)).toEqual(["ext-users"]);

    // The other user is untouched.
    expect(await groupNames(otherUserId)).toEqual(["devs", "vpn-users"]);
  });

  it("incomplete snapshot denies access and drops sessions without overwriting prior groups", async () => {
    const userId = await seedAllowedUser("sub-incomplete-1");
    const session = await createSession(db, userId, 3600);
    expect(await getSession(db, session.id)).not.toBeNull();

    const outcome = await findOrCreateUser(
      db,
      { ...claims({ subject: "sub-incomplete-1", groups: ["vpn-users"] }), groupsComplete: false },
      OPTS,
    );
    expect(outcome.created).toBe(false);
    expect(outcome.decision.allowed).toBe(false);

    expect(await db.session.count({ where: { userId } })).toBe(0);
    expect(await getSession(db, session.id)).toBeNull();

    // Prior full memberships are preserved — the partial snapshot must not overwrite them.
    expect(await groupNames(userId)).toEqual(["devs", "vpn-users"]);
  });
});

it("serializes concurrent first logins", async () => {
  const rows = await Promise.all(Array.from({ length: 5 }, () => findOrCreateUser(db, claims({ subject: "sub-race" }), OPTS)));
  expect(new Set(rows.map(r => r.userId)).size).toBe(1);
  expect(rows.filter(r => r.created)).toHaveLength(1);
});

it("waits for a concurrent admin block before identity refresh and session issue", async () => {
  const snapshot = claims({subject:"race-admin"});
  const opts = {...OPTS, revision:"v1"};
  const {userId} = await findOrCreateUser(db,snapshot,opts);
  let refresh!: ReturnType<typeof findOrCreateUser>;
  let issue!: Promise<unknown>;
  await db.$transaction(async tx => {
    await tx.user.update({where:{id:userId},data:{adminBlocked:true,status:"BLOCKED",enabledByPolicy:false}});
    refresh = findOrCreateUser(db,snapshot,opts);
    issue = createSession(db,userId,600,{revision:"v1",created:false,matchedGroup:"vpn-users"}).catch(err => err);
    // Wait until both transactions are actually queued behind this writer.
    await expect.poll(async () => {
      const [row] = await tx.$queryRaw<{n:number}[]>`SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid)) OR
        EXISTS (SELECT 1 FROM pg_stat_activity b WHERE b.pid = ANY(pg_blocking_pids(pg_stat_activity.pid))
          AND pg_backend_pid() = ANY(pg_blocking_pids(b.pid)))`;
      return row?.n;
    }, {timeout:3000}).toBeGreaterThanOrEqual(2);
  });
  expect((await refresh).decision.reason).toBe("LOCALLY_BLOCKED");
  expect(await issue).toMatchObject({httpStatus:403});
  expect(await db.session.count({where:{userId}})).toBe(0);
  expect(await db.auditEvent.count({where:{targetId:String(userId),action:"auth.login.denied"}})).toBe(1);
});