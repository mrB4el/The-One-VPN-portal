import { loadProfiles, type Profile } from "../../services/xui-policy.js";
import { refreshTokens } from "../../services/xui-tokens.js";

export interface PanelConfig {
  xuiPortal?: boolean;
  xuiProfiles?: Profile[];
  xuiTargets?: Profile[];
}
export function configurePanels(env: NodeJS.ProcessEnv, key?: string): PanelConfig {
  const profiles = loadProfiles(env, key);
  return {xuiPortal: !!key && (profiles.length > 0 || env.XUI_PORTAL_PROFILES === "true"),
    xuiTargets: profiles.filter(p => p.managedToken), xuiProfiles: profiles.filter(p => !p.managedToken)};
}
export const refreshPanels = refreshTokens;
