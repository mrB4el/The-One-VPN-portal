import { decryptSubscription } from "../../../services/subscription.js";
import type { PanelModule } from "../modules.js";

// Read-only compatibility with provisioned v1 subscriptions, not a provisioning adapter.
export function swgModule(key?: string): PanelModule {
  return {
    kind: "swg",
    subscription({userId, device}) {
      const value = device.subscriptionCiphertext;
      if (!key || device.protocol.toUpperCase() !== "CSQTT" || !value?.startsWith("v1.")) return;
      const aad = `vpn:v1:${userId}:${device.backendId}:${device.id}`;
      return {kind:"url", open: () => decryptSubscription(key, value, aad)};
    },
  };
}
