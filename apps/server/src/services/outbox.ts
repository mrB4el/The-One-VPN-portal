import type { Prisma } from "@prisma/client";

/**
 * Caller holds the User row lock (update or FOR UPDATE) through commit.
 * Keep revocation intent even for an offline/disabled panel. A worker must
 * recheck the assignment version before dispatch AND before confirmation.
 *
 * 3X-UI is per-device (ADR-0008: one client per device), so it enqueues one
 * suspend per issued device. Other panels (swgPanel/CSQTT) keep one suspend per
 * assignment.
 */
export async function enqueueSuspensions(tx: Prisma.TransactionClient, userId: number) {
  const assignments = await tx.backendUser.findMany({
    where: { userId },
    orderBy: { id: "asc" },
    include: { backend: { select: { kind: true } } },
  });
  let jobsEnqueued = 0;
  for (const row of assignments) {
    const { id, backendId, backend } = row;
    const version = row.desiredStatus === "disabled" ? row.version : row.version + 1;
    if (version !== row.version) {
      await tx.backendUser.update({
        where: { id, version: row.version },
        data: { desiredStatus: "disabled", version },
      });
    }
    if (backend.kind === "3xui") {
      await tx.syncJob.updateMany({
        where: { userId, backendId, status: "PENDING", action: { in: ["provision", "resume"] } },
        data: { status: "SUPERSEDED", completedAt: new Date() },
      });
      const devices = await tx.vpnDevice.findMany({
        where: { userId, backendId, backendResourceId: { not: null } },
        orderBy: { id: "asc" },
      });
      for (const device of devices) {
        const idempotencyKey = `suspend:${id}:${version}:${device.id}`;
        const inserted = await tx.syncJob.createMany({
          data: [{
            userId, backendId, action: "suspend", idempotencyKey,
            payloadJson: { assignmentId: id, version, deviceId: device.id },
          }],
          skipDuplicates: true,
        });
        jobsEnqueued += inserted.count;
      }
      continue;
    }
    const idempotencyKey = `suspend:${id}:${version}`;
    await tx.syncJob.updateMany({
      where: {
        userId, backendId, status: "PENDING",
        action: { in: ["provision", "resume", "suspend"] },
        idempotencyKey: { not: idempotencyKey },
      },
      data: { status: "SUPERSEDED", completedAt: new Date() },
    });
    const inserted = await tx.syncJob.createMany({
      data: [{
        userId, backendId, action: "suspend", idempotencyKey,
        payloadJson: { assignmentId: id, version },
      }],
      skipDuplicates: true,
    });
    jobsEnqueued += inserted.count;
  }
  return { jobsEnqueued, assignments: assignments.length };
}
