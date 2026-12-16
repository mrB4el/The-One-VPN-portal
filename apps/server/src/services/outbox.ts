import type { Prisma } from "@prisma/client";

/**
 * Caller holds the User row lock (update or FOR UPDATE) through commit.
 * Keep revocation intent even for an offline/disabled panel. A worker must
 * recheck the assignment version before dispatch AND before confirmation.
 */
export async function enqueueSuspensions(tx: Prisma.TransactionClient, userId: number) {
  const assignments = await tx.backendUser.findMany({
    where: { userId },
    orderBy: { id: "asc" },
  });
  let jobsEnqueued = 0;
  for (const row of assignments) {
    const { id, backendId } = row;
    const version = row.desiredStatus === "disabled" ? row.version : row.version + 1;
    if (version !== row.version) {
      await tx.backendUser.update({
        where: { id, version: row.version },
        data: { desiredStatus: "disabled", version },
      });
    }

    const idempotencyKey = `suspend:${id}:${version}`;
    // Do not pretend to cancel in-flight calls or mark superseded work as done.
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
