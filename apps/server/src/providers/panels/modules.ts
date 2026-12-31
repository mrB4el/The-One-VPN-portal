import type { Backend, Prisma } from "@prisma/client";
import { z } from "zod";
import { suspensionPolicy } from "./suspension.js";
import { ApiError } from "../../errors.js";

const counter = z.number().int().safe().nonnegative().nullable().optional();
const reading = z.object({
  enabled: z.boolean().optional(), online: counter, up: counter, down: counter,
}).strip().refine(value => Object.values(value).some(v => v != null));

type Access = Awaited<ReturnType<typeof import("../../services/subscription-access.js").subscriptionAccess>>;
export interface SubscriptionContext {
  userId: number;
  device: Access["user"]["devices"][number];
  assignment: Access["user"]["backendUsers"][number];
  assignedGroup: Access["assignedGroup"];
  eligible: Access["eligible"];
}
const observation = z.object({
  panel: z.enum(["enabled", "disabled", "missing", "unknown"]),
  member: z.enum(["present", "absent", "unknown", "not_applicable"]),
}).strip();
export interface PanelModule {
  observeDevice?(panel: Readonly<Backend>, device: {id:number; protocol:string; backendResourceId:string},
    signal: AbortSignal): Promise<z.infer<typeof observation>>;
  // Selecting a delivery never opens a credential. Only the owner reveal calls open().
  subscription?(context: SubscriptionContext): {kind: "url" | "file"; open(): string} | undefined;
  readonly credentialsPrefix?: string;
  reserved?(policy: string): boolean;
  readonly kind: string;
  work?(panel: Backend): Promise<string>;
  poll?(): Promise<{id:number}[]>;
  adminRoutes?(app: import("fastify").FastifyInstance,
    guard: ReturnType<typeof import("../../plugins/session-guard.js").makeSessionGuard>): void;
  assignments?: {
    options(tx: Prisma.TransactionClient, userId: number): Promise<{
      backendId: number; revision: string; restoreVersion?: number; name: string; group: string;
    }[]>;
    request(tx: Prisma.TransactionClient, userId: number, actor: number,
      data: {backendId: number; revision: string; restoreVersion?: number}): Promise<boolean>;
  };
  /** Transaction-local planning only. Do not call upstream inside a login. */
  planLogin?(tx: Prisma.TransactionClient, userId: number): Promise<void>;
  /** Local eligibility hint; ownership and permission are rechecked under lock. */
  resyncRetry?(panel: Readonly<Backend>, error: string | null):
    { protocol: string; allows(assigned: (provider:string, group:string) => boolean, allUsers:boolean): boolean } | undefined;
  /** Only modules implementing the per-device provision/remove job contract. */
  readonly devices?: {
    legacyPath?: string;
    resolve(panel: Readonly<Backend>): {
      provider: string; group: string; allows(assigned: (provider:string, group:string) => boolean, allUsers:boolean): boolean;
      limit: number; revision: string;
      protocol: string; slotPrefix: string;
      ownsIssued(id: number, policy: string): boolean;
    } | undefined;
  };
  readonly monitor?: {
    /** Local eligibility only. Inventory must never contact remote panels. */
    supports(panel: Readonly<Backend>): boolean;
    read(panel: Readonly<Backend>): Promise<z.infer<typeof reading>>;
  };
}

export function createPanelModules(entries: readonly PanelModule[]) {
  const modules = new Map<string, PanelModule>();
  for (const entry of entries) {
    const kind = entry.kind;
    if (!kind.trim() || kind !== kind.trim() || modules.has(kind)) {
      throw new Error("Invalid or duplicate panel module");
    }
    if (entry.devices && suspensionPolicy(entry.kind).scope !== "device") {
      throw new Error("Device suspension policy required before enabling device management");
    }
    if (entry.devices && typeof entry.devices.resolve !== "function") {
      throw new Error("Device resolver required before enabling device management");
    }
    if (entry.devices && typeof entry.work !== "function") {
      throw new Error("Worker handler required before enabling device management");
    }
    modules.set(entry.kind, entry);
  }
  function resolve(panel: Backend) {
    const monitor = modules.get(panel.kind)?.monitor;
    return panel.enabled && monitor?.supports(panel) ? monitor : undefined;
  }
  return {
    async work(panel: Backend) {
      if (!panel.enabled) return "IDLE";
      return modules.get(panel.kind)?.work?.(panel) ?? "UNSUPPORTED";
    },
    mountAdmin(...args: Parameters<NonNullable<PanelModule["adminRoutes"]>>) {
      for (const entry of modules.values()) entry.adminRoutes?.(...args);
    },
    async assignmentOptions(tx: Prisma.TransactionClient, userId: number) {
      const panels = [];
      for (const entry of modules.values()) {
        if (entry.assignments) panels.push(...await entry.assignments.options(tx, userId));
      }
      return panels.map(({backendId, revision, name, group, restoreVersion}) =>
        ({backendId, revision, name, group, ...(restoreVersion !== undefined && {restoreVersion})}));
    },
    async requestAssignment(tx: Prisma.TransactionClient, userId: number, actor: number,
      data: {backendId: number; revision: string; restoreVersion?: number}) {
      // Each adapter rechecks the locked panel kind, revision and membership before writing.
      const row = await tx.backend.findUnique({where:{id:data.backendId},select:{kind:true, enabled:true}});
      if (!row?.enabled) return false;
      return modules.get(row.kind)?.assignments?.request(tx, userId, actor, data) ?? false;
    },
    async planLogin(tx: Prisma.TransactionClient, userId: number) {
      for (const entry of modules.values()) await entry.planLogin?.(tx, userId);
    },
    resyncRetry(panel: Backend, error: string | null) {
      if (panel.enabled) return modules.get(panel.kind)?.resyncRetry?.(panel, error);
    },
    deviceAliases: entries.flatMap(({kind, devices}) => devices?.legacyPath
      ? [{kind, path: devices.legacyPath}] : []),
    devicePolicy(panel: Backend) {
      if (panel.enabled) return modules.get(panel.kind)?.devices?.resolve(panel);
    },
    reserved(kind: string, policy: string) {
      return modules.get(kind)?.reserved?.(policy) ?? false;
    },
    subscription(context: SubscriptionContext) {
      const { kind, credentialsRef } = context.assignment.backend;
      if (entries.some(m => m.kind !== kind && m.credentialsPrefix && credentialsRef.startsWith(m.credentialsPrefix))) return;
      return modules.get(kind)?.subscription?.(context);
    },
    capabilities(panel: Backend) {
      return resolve(panel) ? { monitoring: true } : undefined;
    },
    async observeDevice(panel: Backend, device: {id:number; protocol:string; backendResourceId:string}) {
      const observe = modules.get(panel.kind)?.observeDevice;
      if (!panel.enabled || !observe) throw new ApiError("BACKEND_UNSUPPORTED", "Observation unavailable", 501);
      try {
        return observation.parse(await observe(panel, device, AbortSignal.timeout(10000)));
      } catch {
        return {panel:"unknown", member:"unknown"} as const;
      }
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
