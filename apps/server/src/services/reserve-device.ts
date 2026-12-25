import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";

// Caller holds the user and panel locks and checks access and capacity.
export async function reserveDevice(tx: Prisma.TransactionClient, userId:number, title:string, panel:{
  backendId:number; assignmentId:number; version:number; revision:string;
  policy:{protocol:string;slotPrefix:string};
}) {
  const {backendId}=panel;
  const { id } = await tx.vpnDevice.create({
    data: {
      userId,
      backendId,
      title,
      protocol: panel.policy.protocol,
      policy: panel.policy.slotPrefix + randomUUID(),
      desiredStatus: "requested",
    },
  });
  // Issue the client for this device (ADR-0008). The worker creates the
  // client and seals the subscription; readback decides success.
  await tx.syncJob.create({
    data: {
      userId,
      backendId,
      action: "provision",
      idempotencyKey: `provision:${panel.assignmentId}:${panel.version}:${id}`,
      payloadJson: {
        assignmentId: panel.assignmentId,
        version: panel.version,
        revision: panel.revision,
        deviceId: id,
      },
    },
  });
  return id;
}
