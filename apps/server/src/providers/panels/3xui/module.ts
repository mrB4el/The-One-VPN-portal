import type { AppDeps } from "../../../app.js";
import { xuiRoutes } from "../../../routes/xui.js";
import { assignmentOptions, requestAssignment } from "../../../services/xui-policy.js";
import { processPanel } from "./worker.js";
import { ApiError } from "../../../errors.js";
import { vlessAad } from "./subscription.js";
import { decryptSubscription } from "../../../services/subscription.js";
import { canReadPanel, resolvePanel, planXui } from "../../../services/xui-policy.js";
import { policyAllows } from "../../../services/xui-groups.js";
import { refreshTokens } from "../../../services/xui-tokens.js";
import type { PanelModule } from "../modules.js";
import { publicFetch } from "./profiles.js";
import { manifest } from "./manifest.js";
import { XuiClient } from "../xui.js";

import * as lucx from "../lucx/adapter.js";

export function xuiModule(deps: AppDeps): PanelModule {
  const {db, config, xuiFetch} = deps;
  return {
    kind: manifest.kind,
    credentialsPrefix: "xui:",
    adminRoutes: (app, guard) => xuiRoutes(app, deps, guard),
    work: panel => processPanel(db, config, panel, xuiFetch),
    assignments: {
      options: (tx, id) => assignmentOptions(tx, config, id),
      request: (tx, id, actor, data) => requestAssignment(tx, config, id, actor, data),
    },
    reserved: policy => policy.startsWith("xui-slot:"),
    subscription({userId, device, assignment, assignedGroup, eligible}) {
      const key = config.subscriptionKeyHex;
      const {backendId, backendResourceId, subscriptionCiphertext: value} = device;
      const protocol=resolvePanel(config,assignment.backend)?.policy.protocol;
      if (protocol && protocol!=="VLESS") {
        if (!key || !backendResourceId || device.protocol!==protocol || !value?.startsWith("lx1.") ||
            !canReadPanel(config,assignment.backend,assignedGroup,!!eligible)) return;
        const binding={userId,backendId,deviceId:device.id,assignmentId:assignment.id,
          version:assignment.version,externalResourceId:backendResourceId};
        return {kind:protocol==="CSQTT" ? "url":"file",open:()=>lucx.open(key,binding,protocol,value)};
      }
      if (!key || !backendResourceId || device.protocol !== "VLESS" || !value?.startsWith("v2.") ||
          !canReadPanel(config, assignment.backend, assignedGroup, !!eligible)) return;
      const aad = vlessAad({userId, backendId, deviceId:device.id, assignmentId:assignment.id,
        version:assignment.version, externalResourceId:backendResourceId});
      return {kind:"url", open: () => decryptSubscription(key, value, aad)};
    },
    planLogin: (tx, userId) => planXui(tx, config, userId),
    resyncRetry(panel, error) {
      if (error !== "XUI_SUB_UNVERIFIED" || !config.subscriptionKeyHex) return;
      const policy = resolvePanel(config, panel)?.policy;
      if (policy) return {
        protocol: policy.protocol ?? "VLESS",
        allows: (assigned, allUsers) => policyAllows(policy, assigned, allUsers),
      };
    },
    devices: {
      legacyPath: "/api/me/xui-devices",
      resolve(panel) {
        const entry = resolvePanel(config, panel);
        if (!entry) return;
        const {provider, group, limit, revision} = entry.policy;
        return {
          provider, group, allows: (assigned, allUsers) => policyAllows(entry.policy, assigned, allUsers),
          limit, revision, protocol: entry.policy.protocol ?? "VLESS", slotPrefix: "xui-slot:",
          ownsIssued: (id, policy) => policy === "default-employee" || policy === `xui-device:${id}`,
        };
      },
    },
    async observeDevice(panel, device, signal) {
      await refreshTokens(db, config);
      const entry = resolvePanel(config, panel);
      if (!entry || (entry.policy.protocol ?? "VLESS") !== device.protocol)
        return {panel:"unknown", member:"unknown"};
      const {target, policy} = entry;
      const client = new XuiClient(target.base, target.token, xuiFetch ?? (target.portal ? publicFetch : fetch), lucx.mode(policy,target));
      return client.observeDevice({panelGuid:target.guid, inboundId:policy.inboundId, deviceId:device.id},
        target.key, device.backendResourceId, signal);
    },
    monitor: {
      supports: panel => Boolean(resolvePanel(config, panel)),
      async read(panel) {
        await refreshTokens(db, config);
        const entry = resolvePanel(config, panel);
        if (!entry) throw new ApiError("BACKEND_UNAVAILABLE", "Panel unavailable", 502);
        const { target, policy } = entry;
        return new XuiClient(target.base, target.token, xuiFetch ?? (target.portal ? publicFetch : fetch), lucx.mode(policy,target)).monitor(target.guid, policy.inboundId);
      },
    },
  };
}