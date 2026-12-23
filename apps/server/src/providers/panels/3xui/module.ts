import type { AppDeps } from "../../../app.js";
import { ApiError } from "../../../errors.js";
import { resolvePanel, planXui } from "../../../services/xui-policy.js";
import { refreshTokens } from "../../../services/xui-tokens.js";
import type { PanelModule } from "../modules.js";
import { XuiClient } from "../xui.js";

export function xuiModule({db, config, xuiFetch}: AppDeps): PanelModule {
  return {
    kind: "3xui",
    planLogin: (tx, userId) => planXui(tx, config, userId),
    monitor: {
      supports: panel => Boolean(resolvePanel(config, panel)),
      async read(panel) {
        await refreshTokens(db, config);
        const entry = resolvePanel(config, panel);
        if (!entry) throw new ApiError("BACKEND_UNAVAILABLE", "Panel unavailable", 502);
        const { target, policy } = entry;
        return new XuiClient(target.base, target.token, xuiFetch).monitor(target.guid, policy.inboundId);
      },
    },
  };
}
