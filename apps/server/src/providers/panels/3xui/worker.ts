import type { PrismaClient, Backend } from "@prisma/client";
import type { AppConfig } from "../../../config.js";
import { backfillPanel, resolvePanel } from "../../../services/xui-policy.js";
import { refreshTokens } from "../../../services/xui-tokens.js";
import { XuiClient } from "../xui.js";
import { runXuiRemoval } from "../../../workers/xui-removal.js";
import { runXuiProvision } from "../../../workers/xui-provision.js";
import { runXuiRefresh } from "../../../workers/xui.js";

import { mode } from "../lucx/adapter.js";

export async function processPanel(
  db: PrismaClient,
  config: AppConfig,
  b: Backend,
  fetchImpl: typeof fetch = fetch,
) {
  const entry = resolvePanel(config, b);
  const encryptionKey = config.subscriptionKeyHex;
  if (!entry || !b.enabled || !encryptionKey) throw Error("XUI_CONFIG");
  if (entry.target.portal && fetchImpl === fetch) fetchImpl = publicFetch;
  const removal = await runXuiRemoval(db, b, config, fetchImpl);
  if (removal !== "IDLE") return removal;
  if (entry.policy.backfill) await backfillPanel(db,config,b);
  const provision = await runXuiProvision(db, b, config, fetchImpl);
  if (provision !== "IDLE") return provision;
  const { target, policy } = entry;
  const client = new XuiClient(target.base, target.token, fetchImpl, mode(policy,target));
  return runXuiRefresh(db, b, config, (binding) =>
    client.sealSubscription(
      { deviceId: binding.deviceId, panelGuid: target.guid, inboundId: policy.inboundId },
      target.key,
      { ...binding, base: target.subBase, encryptionKey }, fetchImpl,
    ),
  );
}


import { publicFetch } from "./profiles.js";
import { manifest } from "./manifest.js";
import type { PanelModule } from "../modules.js";

export function managedWorker(db: PrismaClient, config: AppConfig, send?: typeof fetch): PanelModule {
  return {
    kind: manifest.kind,
    work: panel => processPanel(db, config, panel, send),
    async poll() {
      const refreshed = await refreshTokens(db, config).then(() => true, () => false);
      if (!refreshed) console.error("XUI_TOKEN_REFRESH_FAILED");
      // A failed refresh evicts managed tokens; static profiles can still run.
      const refs = config.xuiProfiles?.map(p => `xui:${p.id}`) ?? [];
      if (!refs.length) return [];
      return db.backend.findMany({where:{kind:manifest.kind, enabled:true, credentialsRef:{in:refs}},
        select:{id:true}, orderBy:{id:"asc"}});
    },
  };
}