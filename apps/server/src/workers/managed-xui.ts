// Compatibility exports for existing integrations and the isolated panel stand.
import type { PrismaClient } from "@prisma/client";
import type { AppConfig } from "../config.js";
import { managedWorker } from "../providers/panels/3xui/worker.js";
import { panelRunner } from "./panels.js";

export async function runManagedOnce(db: PrismaClient, config: AppConfig, backendId: number, send?: typeof fetch) {
  const entry = managedWorker(db, config, send);
  return panelRunner(db, [entry]).once(backendId, entry.kind);
}
export async function watchManaged(db: PrismaClient, config: AppConfig, signal: AbortSignal,
  report: (id:number, status:string) => void) {
  if (!config.xuiPortal && !config.xuiProfiles?.length && !config.xuiTargets?.length) throw Error("XUI_CONFIG");
  return panelRunner(db, [managedWorker(db, config)]).watch(signal, report);
}
