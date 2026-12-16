import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../app.js";
import { ApiError } from "../errors.js";
import { makeSessionGuard } from "../plugins/session-guard.js";
import { evaluateAccess } from "../services/policy.js";
import { parseCsvList, parseRoleMap } from "../config.js";

/**
 * User API (§17). These endpoints NEVER accept an arbitrary userId —
 * they always operate on the authenticated session owner.
 */
export async function meRoutes(
  app: FastifyInstance,
  deps: AppDeps,
): Promise<void> {
  const guard = makeSessionGuard(deps.db, deps.config.cookieName);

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

      const memberships = await deps.db.userGroup.findMany({
        where: { userId },
        include: { group: true },
      });
      const groups = memberships.map((m) => m.group.name);

      const user = await deps.db.user.findUnique({ where: { id: userId } });
      if (user === null) {
        throw new ApiError("USER_NOT_FOUND", "User not found", 404);
      }

      const decision = evaluateAccess({
        // IdP-side freshness (active flag, group removals) is verified by
        // SCIM/polling + reconciliation (Phase 4); here we evaluate the
        // locally known state.
        claims: { groups, active: true },
        adminBlocked: user.adminBlocked,
        allowedGroups: parseCsvList(deps.config.vpnAllowedGroups),
      });

      return {
        allowed: decision.allowed,
        reason: decision.reason,
        matchedGroup: decision.matchedGroup,
        status: user.status,
        enabledByPolicy: user.enabledByPolicy,
        lastSeenAt: user.lastSeenAt,
        note:
          "IdP freshness is verified by reconciliation; local state may lag between syncs",
      };
    },
  );
}