import { manifest as managed } from "./3xui/manifest.js";

export type SuspensionPolicy =
  | { readonly scope: "assignment" }
  | { readonly scope: "device"; readonly assignmentRefusal: string };

// A durable cleanup policy must remain available when a module is offline.
// Legacy adapters enqueue assignment intents; dispatch still requires an exact
// registered instance match and verified suspension proof.
const policies = new Map<string, SuspensionPolicy>([[managed.kind, managed.suspension]]);
const legacy = {scope: "assignment"} as const;
export function suspensionPolicy(kind: string): SuspensionPolicy {
  return policies.get(kind) ?? legacy;
}

export function suspensionKey(assignmentId: number, version: number, deviceId?: number) {
  const key = `suspend:${assignmentId}:${version}`;
  return deviceId === undefined ? key : `${key}:${deviceId}`;
}
