import type { Prisma } from "@prisma/client";
import { ApiError } from "../../../errors.js";
import { decryptSubscription } from "../../../services/subscription.js";
import { createCipheriv, randomBytes } from "node:crypto";

import * as lucx from "../lucx/adapter.js";

export interface SubscriptionBinding {
  userId: number;
  backendId: number;
  deviceId: number;
  assignmentId: number;
  version: number;
  externalResourceId: string;
}

export function vlessAad(b: SubscriptionBinding) {
  return `vpn:v2:3xui:vless:${b.userId}:${b.backendId}:${b.deviceId}:${b.assignmentId}:${b.version}:${b.externalResourceId}`;
}

export function encryptVlessUrl(key: string, url: string, binding: SubscriptionBinding) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "hex"), iv);
  cipher.setAAD(Buffer.from(vlessAad(binding)));
  const data = Buffer.concat([cipher.update(url, "utf8"), cipher.final()]);
  return "v2." + [iv, data, cipher.getAuthTag()].map(b => b.toString("base64url")).join(".");
}
// Caller owns the transaction and policy/lease checks. No network I/O here.
export async function storeVlessSubscription(
  tx: Prisma.TransactionClient, input: SubscriptionBinding, value: string, key: string, protocol?: lucx.Protocol,
) {
  const binding = { ...input };
  const { userId, deviceId, backendId, assignmentId, version, externalResourceId } = binding;
  if (protocol && protocol!=="VLESS") lucx.open(key,binding,protocol,value);
  else decryptSubscription(key, value, vlessAad(binding));
  await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "BackendUser" WHERE id=${assignmentId} AND "userId"=${userId} FOR UPDATE`;
  const { count } = await tx.vpnDevice.updateMany({
    where: {
      id: deviceId, userId, backendId, backendResourceId: externalResourceId,
      protocol: protocol ?? "VLESS", desiredStatus: "enabled", confirmedStatus: "enabled",
      backend: { kind: "3xui", enabled: true },
      user: {
        status: "ACTIVE", adminBlocked: false, enabledByPolicy: true,
        backendUsers: { some: {
          id: assignmentId, backendId, version,
          desiredStatus: "enabled", confirmedStatus: "enabled", lastError: null,
          lastSyncedAt: { not: null },
        } },
      },
    },
    data: { subscriptionCiphertext: value },
  });
  if (count !== 1) throw new ApiError("CONFLICT", "STALE_SUBSCRIPTION", 409);
}