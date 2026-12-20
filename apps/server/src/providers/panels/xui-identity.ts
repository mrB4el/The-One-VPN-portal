import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import { ApiError } from "../../errors.js";

const assignment = z.object({
  panelGuid: z.string().uuid(),
  deviceId: z.number().int().safe().positive(),
  inboundId: z.number().int().safe().positive(),
}).strict();
export type VlessAssignment = z.infer<typeof assignment>;

// One identity per device on a pinned panel (ADR-0008: one device = one client).
// Never derive from an email address, access token, job ID or retry counter.
// A key change must conflict.
export function vlessIdentity(target: VlessAssignment, key: string) {
  if (!assignment.safeParse(target).success || !/^[a-f0-9]{64}$/.test(key)) {
    throw new ApiError("INVALID_REQUEST", "XUI_CONFIG", 400);
  }
  const context = `portal/v1/${target.panelGuid}/${target.deviceId}`;
  const digest = (label: string) => createHmac("sha256", Buffer.from(key, "hex"))
    .update(`${context}/${label}`).digest();
  const bytes = digest("vless");
  bytes[6] = (bytes[6]! & 15) | 64;
  bytes[8] = (bytes[8]! & 63) | 128;
  const hex = bytes.subarray(0, 16).toString("hex");
  return {
    email: "portal-" + createHash("sha256").update(context).digest("hex").slice(0, 32),
    id: [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-"),
    subId: digest("subscription").subarray(0, 16).toString("hex"),
    enable: true,
  };
}
