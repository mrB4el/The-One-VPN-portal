import type { AppDeps } from "../../app.js";
import { xuiModule } from "./3xui/module.js";
import { swgModule } from "./swg/module.js";
import { createPanelModules, type PanelModule } from "./modules.js";

export interface PanelDependencies {
  panelModules?: readonly PanelModule[];
  xuiFetch?: typeof fetch;
}

export function installPanels(deps: AppDeps) {
  return createPanelModules([xuiModule(deps), swgModule(deps.config.subscriptionKeyHex), ...(deps.panelModules ?? [])]);
}
