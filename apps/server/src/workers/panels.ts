import { setTimeout as delay } from "node:timers/promises";
import type { PrismaClient } from "@prisma/client";
import { createPanelModules, type PanelModule } from "../providers/panels/modules.js";

// Reload each instance immediately before dispatch. Never trust a stale poll snapshot.
export function panelRunner(db: PrismaClient, entries: readonly PanelModule[]) {
  const modules = createPanelModules(entries);
  async function once(id: number, expectedKind: string) {
    const panel = await db.backend.findUniqueOrThrow({where:{id}});
    if (panel.kind !== expectedKind) return "UNSUPPORTED";
    return modules.work(panel);
  }
  async function watch(signal: AbortSignal, report: (id:number, status:string) => void) {
    while (!signal.aborted) {
      for (const entry of entries) {
        if (signal.aborted) return;
        if (!entry.poll || !entry.work) continue;
        const rows = await entry.poll().catch(() => {
          console.error("PANEL_POLL_FAILED");
          return [];
        });
        for (const {id} of rows) {
          if (signal.aborted) return;
          report(id, await once(id, entry.kind).catch(() => "WORKER_ERROR"));
        }
      }
      if (!signal.aborted) await delay(2000, undefined, {signal}).catch(error => {
        if (!signal.aborted) throw error;
      });
    }
  }
  return {once, watch};
}
