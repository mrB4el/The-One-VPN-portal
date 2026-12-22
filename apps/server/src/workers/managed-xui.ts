import { setTimeout as delay } from "node:timers/promises";
import type { PrismaClient, Backend } from "@prisma/client";
import type { AppConfig } from "../config.js";
import { resolvePanel } from "../services/xui-policy.js";
import { refreshTokens } from "../services/xui-tokens.js";
import { XuiClient } from "../providers/panels/xui.js";
import { runXuiRemoval } from "./xui-removal.js";
import { runXuiProvision } from "./xui-provision.js";
import { runXuiRefresh } from "./xui.js";

export async function runManagedOnce(
  db: PrismaClient,
  config: AppConfig,
  backendId: number,
  fetchImpl: typeof fetch = fetch,
) {
  const b = await db.backend.findUniqueOrThrow({ where: { id: backendId } });
  const entry = resolvePanel(config, b);
  const encryptionKey = config.subscriptionKeyHex;
  if (!entry || !b.enabled || !encryptionKey) throw Error("XUI_CONFIG");
  const removal = await runXuiRemoval(db, b, config, fetchImpl);
  if (removal !== "IDLE") return removal;
  const provision = await runXuiProvision(db, b, config, fetchImpl);
  if (provision !== "IDLE") return provision;
  const { target, policy } = entry;
  const client = new XuiClient(target.base, target.token, fetchImpl);
  return runXuiRefresh(db, b, config, (binding) =>
    client.sealSubscription(
      { deviceId: binding.deviceId, panelGuid: target.guid, inboundId: policy.inboundId },
      target.key,
      { ...binding, base: target.subBase, encryptionKey },
    ),
  );
}

// Opt-in process, not an API timer. Drain the current lease on SIGTERM, then stop.
export async function watchManaged(
  db: PrismaClient,
  config: AppConfig,
  signal: AbortSignal,
  report: (id: number, status: string) => void,
) {
  if (!config.xuiProfiles?.length && !config.xuiTargets?.length) throw Error("XUI_CONFIG");
  let failed = false;
  while (!signal.aborted) {
    const refreshed = await refreshTokens(db, config).then(() => true, () => false);
    if (!refreshed && !failed) console.error("XUI_TOKEN_REFRESH_FAILED");
    failed = !refreshed;
    // A failed refresh evicts managed tokens; static profiles can still run.
    const refs = config.xuiProfiles?.map(p => `xui:${p.id}`) ?? [];
    const rows = !refs.length ? [] : await db.backend.findMany({
      where: { kind: "3xui", enabled: true, credentialsRef: { in: refs } },
      select: { id: true },
      orderBy: { id: "asc" },
    }).catch(() => {
      if (!failed) console.error("XUI_BACKEND_LIST_FAILED");
      return [];
    });
    for (const { id } of rows) {
      if (signal.aborted) return;
      const status = await runManagedOnce(db, config, id).catch(
        () => "WORKER_ERROR",
      );
      report(id, status);
    }
    if (!signal.aborted)
      await delay(2000, undefined, { signal }).catch((error) => {
        if (!signal.aborted) throw error;
      });
  }
}
