import type { Prisma } from "@prisma/client";
import { ApiError } from "../errors.js";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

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
// Never reinterpret legacy ciphertext as a URL or contact a panel here.
export function decryptSubscription(key: string, value: string, aad: string): string {
  try {
    if (
      value.length > 4096 ||
      !value.startsWith(aad.startsWith("vpn:v2:") ? "v2." : "v1.") ||
      !/^v[12]\.[\w-]{16}\.[\w-]+\.[\w-]{22}$/.test(value)
    )
      throw new Error();
    const [, iv, data, tag] = value.split(".");
    const cipher = createDecipheriv(
      "aes-256-gcm",
      Buffer.from(key, "hex"),
      Buffer.from(iv!, "base64url"),
      { authTagLength: 16 },
    );
    cipher.setAAD(Buffer.from(aad));
    cipher.setAuthTag(Buffer.from(tag!, "base64url"));
    const raw = Buffer.concat([
      cipher.update(Buffer.from(data!, "base64url")),
      cipher.final(),
    ]);
    const url = raw.toString("utf8");
    if (raw.length > 2048 || !/^https:\/\/[^\s]+$/.test(url)) throw new Error();
    const parsed = new URL(url);
    if (parsed.username || parsed.password) throw new Error();
    return url;
  } catch {
    throw new ApiError("BACKEND_UNAVAILABLE", "Subscription unavailable", 503);
  }
}

// Caller owns the transaction and policy/lease checks. No network I/O here.
export async function storeVlessSubscription(
  tx: Prisma.TransactionClient, input: SubscriptionBinding, value: string, key: string,
) {
  const binding = { ...input };
  const { userId, deviceId, backendId, assignmentId, version, externalResourceId } = binding;
  decryptSubscription(key, value, vlessAad(binding));
  await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "BackendUser" WHERE id=${assignmentId} AND "userId"=${userId} FOR UPDATE`;
  const { count } = await tx.vpnDevice.updateMany({
    where: {
      id: deviceId, userId, backendId, backendResourceId: externalResourceId,
      protocol: "VLESS", desiredStatus: "enabled", confirmedStatus: "enabled",
      backend: { kind: "3xui", enabled: true },
      user: {
        status: "ACTIVE", adminBlocked: false, enabledByPolicy: true,
        backendUsers: { some: {
          id: assignmentId, backendId, version, externalResourceId,
          desiredStatus: "enabled", confirmedStatus: "enabled", lastError: null,
          lastSyncedAt: { not: null },
        } },
      },
    },
    data: { subscriptionCiphertext: value },
  });
  if (count !== 1) throw new ApiError("CONFLICT", "STALE_SUBSCRIPTION", 409);
}
