import { deviceRoutes } from "./devices.js";
import { subscriptionRoutes } from "./subscriptions.js";
import { policyRevisions } from "../services/policy.js";
import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../app.js";
import { ApiError } from "../errors.js";
import { makeSessionGuard } from "../plugins/session-guard.js";
import { evaluateAccess } from "../services/policy.js";
import { parseCsvList, providers } from "../config.js";

/**
 * User API (§17). These endpoints NEVER accept an arbitrary userId —
 * they always operate on the authenticated session owner.
 */
export async function meRoutes(
  app: FastifyInstance,
  deps: AppDeps,
  modules: import("../providers/panels/modules.js").PanelModules,
): Promise<void> {
  const guard = makeSessionGuard(deps.db, deps.config.cookieName, policyRevisions(deps.config));

  subscriptionRoutes(app, deps, guard, rejectUserId, modules);
  deviceRoutes(app, deps, guard, rejectUserId, modules);
  for (const alias of modules.deviceAliases) deviceRoutes(app, deps, guard, rejectUserId, modules, alias);

  function rejectUserId(req: { query: unknown }): void {
    const query = req.query as Record<string, unknown>;
    if ("userId" in query || "user_id" in query) {
      throw new ApiError(
        "INVALID_REQUEST",
        "This endpoint does not accept userId; it always refers to the session owner",
        400,
      );
    }
  }

  app.get(
    "/api/me",
    { preHandler: guard },
    async (req) => {
      rejectUserId(req);
      return {
        user: req.user,
        csrfToken: req.csrfToken,
      };
    },
  );

  app.get(
    "/api/me/access",
    { preHandler: guard },
    async (req) => {
      rejectUserId(req);
      const userId = req.user?.id;
      if (userId === undefined) {
        throw new ApiError("SESSION_REQUIRED", "Authentication required", 401);
      }

      const user = await deps.db.user.findUnique({
        where: { id: userId },
        include: { groups: { include: { group: true } } },
      });
      if (user === null) {
        throw new ApiError("USER_NOT_FOUND", "User not found", 404);
      }
      const groups = user.groups
        .filter(({ group }) => group.providerId === user.issuer)
        .map(({ group }) => group.name);
      const decision = evaluateAccess({
        claims: { groups, active: user.enabledByPolicy },
        adminBlocked: user.adminBlocked,
        allowedGroups: parseCsvList(providers(deps.config).find(p => p.oidcIssuerUrl === user.issuer)?.vpnAllowedGroups ?? ""),
      });

      return {
        allowed: decision.allowed,
        reason: decision.reason,
        matchedGroup: decision.matchedGroup,
        status: user.status,
        enabledByPolicy: user.enabledByPolicy,
        lastSeenAt: user.lastSeenAt,
        note:
          "Based on the last local identity check, not a live directory lookup",
      };
    },
  );
}
