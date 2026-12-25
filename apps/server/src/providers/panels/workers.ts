import type { PrismaClient } from "@prisma/client";
import type { AppConfig } from "../../config.js";
import type { PanelModule } from "./modules.js";
import { managedWorker } from "./3xui/worker.js";

// Register only modules configured for this worker process.
export function panelWorkers(db: PrismaClient, config: AppConfig): PanelModule[] {
  const workers: PanelModule[] = [];
  if (config.xuiPortal || config.xuiProfiles?.length || config.xuiTargets?.length) {
    workers.push(managedWorker(db, config));
  }
  return workers;
}
