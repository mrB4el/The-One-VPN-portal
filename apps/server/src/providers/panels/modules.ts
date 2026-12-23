import type { Backend, Prisma } from "@prisma/client";
import { z } from "zod";
import { ApiError } from "../../errors.js";

const counter = z.number().int().safe().nonnegative().nullable().optional();
const reading = z.object({
  enabled: z.boolean().optional(), online: counter, up: counter, down: counter,
}).strip().refine(value => Object.values(value).some(v => v != null));

export interface PanelModule {
  readonly kind: string;
  /** Transaction-local planning only. Do not call upstream inside a login. */
  planLogin?(tx: Prisma.TransactionClient, userId: number): Promise<void>;
  readonly monitor?: {
    /** Local eligibility only. Inventory must never contact remote panels. */
    supports(panel: Readonly<Backend>): boolean;
    read(panel: Readonly<Backend>): Promise<z.infer<typeof reading>>;
  };
}

export function createPanelModules(entries: readonly PanelModule[]) {
  const modules = new Map<string, PanelModule>();
  for (const entry of entries) {
    if (!entry.kind.trim() || modules.has(entry.kind)) throw new Error("Invalid or duplicate panel module");
    modules.set(entry.kind, entry);
  }
  function resolve(panel: Backend) {
    const monitor = modules.get(panel.kind)?.monitor;
    return panel.enabled && monitor?.supports(panel) ? monitor : undefined;
  }
  return {
    async planLogin(tx: Prisma.TransactionClient, userId: number) {
      for (const entry of modules.values()) await entry.planLogin?.(tx, userId);
    },
    capabilities(panel: Backend) {
      return resolve(panel) ? { monitoring: true } : undefined;
    },
    async monitor(panel: Backend) {
      const provider = resolve(panel);
      if (!provider) throw new ApiError("BACKEND_UNSUPPORTED", "Monitoring unavailable", 501);
      const parsed = reading.safeParse(await provider.read(panel));
      if (!parsed.success) throw new ApiError("BACKEND_UNAVAILABLE", "Invalid panel metrics", 502);
      return parsed.data;
    },
  };
}
export type PanelModules = ReturnType<typeof createPanelModules>;
