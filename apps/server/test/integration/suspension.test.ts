import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, expect, it, vi } from "vitest";
import { testDatabaseUrl } from "../database.js";
import { enqueueSuspensions } from "../../src/services/outbox.js";
import { runSuspension } from "../../src/workers/suspension.js";
import {
  createPanelRegistry,
  type PanelAdapter,
} from "../../src/providers/panels/registry.js";

const db = new PrismaClient({ datasourceUrl: testDatabaseUrl(process.env) });
const issuer = "https://worker.test";
afterAll(async () => {
  await db.user.deleteMany({ where: { issuer } });
  await db.backend.deleteMany({ where: { kind: "worker-fixture" } });
  await db.$disconnect();
});
const live = { disabled: false, activeSessions: 1, reconnectDenied: false };
const proof = { disabled: true, activeSessions: 0, reconnectDenied: true };
it("xui gate refuses even a purported proof without contacting the adapter", async () => {
  const f = await fixture();
  try {
    await db.backend.update({where:{id:f.backend.id}, data:{kind:"3xui"}});
    f.backend.kind = "3xui";
    f.inspect.mockResolvedValue(proof);
    expect(await f.run()).toBe("UNSUPPORTED");
    expect(f.inspect).not.toHaveBeenCalled();
    expect((await f.assignment()).confirmedStatus).toBe("enabled");
  } finally {
    await db.backend.update({where:{id:f.backend.id}, data:{kind:"worker-fixture"}});
  }
});
it("keeps per-device intents out of assignment leases, including on repeated blocks", async () => {
  const f = await fixture();
  const userId = f.user.id, backendId = f.backend.id;
  try {
    await db.backend.update({where:{id:backendId},data:{kind:"3xui"}});
    f.backend.kind = "3xui";
    await db.syncJob.delete({where:{idempotencyKey:f.key}});
    const issued = [];
    for (const policy of ["a", "b", "reserved"]) {
      const device = await db.vpnDevice.create({data:{userId, backendId, protocol:"VLESS", policy,
        title:policy, backendResourceId:policy === "reserved" ? null : randomUUID()}});
      if (device.backendResourceId) issued.push(device.id);
    }
    const block = () => db.$transaction(tx => enqueueSuspensions(tx,userId));
    expect((await block()).jobsEnqueued).toBe(2);
    expect((await block()).jobsEnqueued).toBe(0);
    expect(await f.run()).toBe("IDLE");
    const rows = await db.syncJob.findMany({where:{userId, backendId},orderBy:{id:"asc"}});
    expect(rows).toMatchObject(issued.map(deviceId => ({
      status:"PENDING", attempts:0, idempotencyKey:`${f.key}:${deviceId}`,
      payloadJson:{assignmentId:f.row.id,version:1,deviceId},
    })));
    expect(f.inspect).not.toHaveBeenCalled();
  } finally {
    await db.backend.update({where:{id:backendId},data:{kind:"worker-fixture"}});
  }
});

async function fixture() {
  const backend = await db.backend.create({
    data: {
      kind: "worker-fixture",
      name: randomUUID(),
      baseUrl: "https://panel.invalid",
      credentialsRef: "test-only",
    },
  });
  const user = await db.user.create({
    data: {
      issuer,
      subject: randomUUID(),
      displayName: "Test",
      adminBlocked: true,
      status: "BLOCKED",
    },
  });
  const row = await db.backendUser.create({
    data: {
      backendId: backend.id,
      userId: user.id,
      externalResourceId: "remote-7",
      confirmedStatus: "enabled",
    },
  });
  await db.$transaction((tx) => enqueueSuspensions(tx, user.id));
  const key = `suspend:${row.id}:1`;
  const job = () =>
    db.syncJob.findUniqueOrThrow({ where: { idempotencyKey: key } });
  const assignment = () =>
    db.backendUser.findUniqueOrThrow({ where: { id: row.id } });
  const inspect = vi.fn(async () => live);
  const suspend = vi.fn(async () => ({ status: "disabled" as const }));
  const run = (
    adapter: PanelAdapter = { inspectSuspension: inspect, suspend },
  ) =>
    runSuspension(
      db,
      backend,
      createPanelRegistry([backend], new Map([[backend.kind, () => adapter]])),
    );
  const due = () =>
    db.syncJob.update({
      where: { idempotencyKey: key },
      data: { availableAt: new Date(0) },
    });
  return {
    backend,
    user,
    row,
    run,
    key,
    job,
    assignment,
    inspect,
    suspend,
    due,
  };
}

it("claims once under concurrency and commits only verified session termination + reconnect denial", async () => {
  const f = await fixture();
  f.inspect.mockResolvedValueOnce(live).mockResolvedValue(proof);
  const outcomes = await Promise.all([f.run(), f.run()]);
  expect(outcomes.sort()).toEqual(["DONE", "IDLE"]);
  expect(f.suspend).toHaveBeenCalledTimes(1);
  expect(f.suspend).toHaveBeenCalledWith(
    expect.objectContaining({
      externalId: "remote-7",
      version: 1,
      idempotencyKey: f.key,
    }),
  );
  expect(await f.assignment()).toMatchObject({
    confirmedStatus: "disabled",
    lastSyncedAt: expect.any(Date),
  });
  const job = await f.job();
  expect(job).toMatchObject({ status: "DONE", attempts: 1 });
  expect(
    await db.auditEvent.count({
      where: {
        backendId: f.backend.id,
        action: "worker.suspend",
        success: true,
      },
    }),
  ).toBe(1);
});
for (const partial of [
  { ...proof, activeSessions: 1 },
  { ...proof, reconnectDenied: false },
])
  it(
    "does not trust an account-only acknowledgement " + JSON.stringify(partial),
    async () => {
      const f = await fixture();
      f.inspect.mockResolvedValueOnce(live).mockResolvedValue(partial);
      expect(await f.run()).toBe("PENDING");
      expect(await f.run()).toBe("IDLE");
      expect((await f.assignment()).confirmedStatus).toBe("enabled");
      await f.due();
      f.inspect.mockResolvedValue(proof);
      expect(await f.run()).toBe("DONE");
      expect(f.suspend).toHaveBeenCalledTimes(1);
    },
  );
it("reconciles an ambiguous timeout before retry without recording remote error text", async () => {
  const f = await fixture();
  f.suspend.mockRejectedValueOnce(new Error("private-detail"));
  expect(await f.run()).toBe("PENDING");
  expect((await f.job()).lastError).toBe("BACKEND_UNAVAILABLE");
  await f.due();
  f.inspect.mockResolvedValue(proof);
  expect(await f.run()).toBe("DONE");
  expect(f.suspend).toHaveBeenCalledTimes(1);
});
it("rejects legacy payloads and skips unrelated actions", async () => {
  const f = await fixture();
  await db.syncJob.update({
    where: { idempotencyKey: f.key },
    data: { payloadJson: {} },
  });
  await db.syncJob.create({
    data: {
      userId: f.user.id,
      backendId: f.backend.id,
      action: "resync",
      idempotencyKey: randomUUID(),
    },
  });
  expect(await f.run()).toBe("FAILED");
  expect(await f.run()).toBe("IDLE");
  expect(f.inspect).not.toHaveBeenCalled();
});
it("will not dispatch after policy changes during preflight", async () => {
  const f = await fixture();
  f.inspect.mockImplementationOnce(async () => {
    await db.user.update({
      where: { id: f.user.id },
      data: { adminBlocked: false, enabledByPolicy: true, status: "ACTIVE" },
    });
    return live;
  });
  expect(await f.run()).toBe("SUPERSEDED");
  expect(f.suspend).not.toHaveBeenCalled();
});
it("rejects a stale result after a newer assignment version", async () => {
  const f = await fixture();
  f.inspect.mockResolvedValueOnce(live).mockResolvedValue(proof);
  f.suspend.mockImplementationOnce(async () => {
    await db.backendUser.update({
      where: { id: f.row.id },
      data: { version: { increment: 1 }, desiredStatus: "enabled" },
    });
    return { status: "disabled" as const };
  });
  expect(await f.run()).toBe("SUPERSEDED");
  expect((await f.assignment()).confirmedStatus).toBe("enabled");
});
it("does not mutate when verification is unsupported", async () => {
  const f = await fixture();
  expect(await f.run({ suspend: f.suspend })).toBe("UNSUPPORTED");
  expect(f.suspend).not.toHaveBeenCalled();
});
it("bounds offline retries and never sends requests to a disabled backend", async () => {
  const f = await fixture();
  await db.backend.update({
    where: { id: f.backend.id },
    data: { enabled: false },
  });
  for (let i = 1; i <= 5; i++) {
    await f.due();
    expect(await f.run()).toBe(i === 5 ? "FAILED" : "PENDING");
  }
  expect(f.inspect).not.toHaveBeenCalled();
  expect((await f.job()).attempts).toBe(5);
});
it("fences the late owner after lease recovery", async () => {
  const f = await fixture();
  f.inspect.mockImplementationOnce(async () => {
    await db.syncJob.update({
      where: { idempotencyKey: f.key },
      data: { startedAt: new Date(0) },
    });
    f.inspect.mockResolvedValue(proof);
    expect(await f.run()).toBe("DONE");
    return live;
  });
  expect(await f.run()).toBe("LOST");
  expect(f.suspend).not.toHaveBeenCalled();
  expect(await f.job()).toMatchObject({ attempts: 2, status: "DONE" });
});

it("refuses ambiguous ownership on the same panel", async () => {
  const f = await fixture();
  const other = await db.user.create({
    data: { issuer, subject: randomUUID(), displayName: "Other" },
  });
  await db.backendUser.create({
    data: {
      backendId: f.backend.id,
      userId: other.id,
      externalResourceId: "remote-7",
    },
  });
  expect(await f.run()).toBe("FAILED");
  expect(f.inspect).not.toHaveBeenCalled();
});
it("rejects a stale registry before contacting a different panel", async () => {
  const f = await fixture();
  const panels = createPanelRegistry(
    [{ ...f.backend, baseUrl: "https://other.invalid" }],
    new Map([
      [
        f.backend.kind,
        () => ({ inspectSuspension: f.inspect, suspend: f.suspend }),
      ],
    ]),
  );
  expect(await runSuspension(db, f.backend, panels)).toBe("FAILED");
  expect(f.inspect).not.toHaveBeenCalled();
});
it("does not retarget an ambiguous remote call after a mapping change", async () => {
  const f = await fixture();
  f.suspend.mockRejectedValueOnce(new Error("timeout"));
  expect(await f.run()).toBe("PENDING");
  await f.due();
  await db.backendUser.update({
    where: { id: f.row.id },
    data: { externalResourceId: "different" },
  });
  expect(await f.run()).toBe("FAILED");
  expect(f.suspend).toHaveBeenCalledTimes(1);
});
it("refuses invalid evidence before mutating", async () => {
  const f = await fixture();
  f.inspect.mockResolvedValue({ ...proof, activeSessions: -1 });
  expect(await f.run()).toBe("PENDING");
  expect(f.suspend).not.toHaveBeenCalled();
});
