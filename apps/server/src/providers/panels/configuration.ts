import { loadProfiles, type Profile } from "../../services/xui-policy.js";
import { refreshTokens } from "../../services/xui-tokens.js";

export interface PanelConfig {
  xuiProfiles?: Profile[];
  xuiTargets?: Profile[];
}
export function configurePanels(env: NodeJS.ProcessEnv, key?: string): PanelConfig {
  const profiles = loadProfiles(env, key);
  return {xuiTargets: profiles.filter(p => p.managedToken), xuiProfiles: profiles.filter(p => !p.managedToken)};
}
export const refreshPanels = refreshTokens;
