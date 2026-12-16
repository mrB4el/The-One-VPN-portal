import { policyRevision } from "../services/policy.js";
import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../app.js";
import { ApiError, type ErrorCode } from "../errors.js";
import { consumeFlow, storeFlow, FLOW_TTL_SECONDS } from "../auth/flow.js";
import {
  createSession,
  getSession,
  csrfMatches,
} from "../services/session.js";
import { findOrCreateUser } from "../services/identity.js";
import { recordAudit } from "../services/audit.js";
import { cookieSecure, parseCsvList, parseRoleMap } from "../config.js";

const FLOW_COOKIE = "portal_flow";

/**
 * OIDC login/logout (§11). Authorization Code + PKCE; the flow state
 * lives in PostgreSQL. The cookie contains only an opaque HttpOnly handle.
 */
export async function authRoutes(
  app: FastifyInstance,
  deps: AppDeps,
): Promise<void> {
  const { config, db, oidc, logger } = deps;
  const strictRateLimit = { max: config.rateLimitStrictMax };

  app.get(
    "/auth/login",
    { config: { rateLimit: strictRateLimit } },
    async (_req, reply) => {
      const { authorizationUrl, flow } = await oidc.beginLogin();
      reply.cookie(FLOW_COOKIE, await storeFlow(db, config, flow), {
        httpOnly: true,
        secure: cookieSecure(config),
        sameSite: "lax",
        maxAge: FLOW_TTL_SECONDS,
        path: "/",
      });
      reply.redirect(authorizationUrl, 302);
    },
  );

  app.get(
    "/auth/callback",
    { config: { rateLimit: strictRateLimit } },
    async (req, reply) => {
      const raw = req.cookies[FLOW_COOKIE];
      reply.clearCookie(FLOW_COOKIE, { path: "/", secure: cookieSecure(config) });
      const flow = await consumeFlow(db, config, raw);
      if (!flow) {
        throw new ApiError("AUTH_FAILED", "Login flow expired or missing", 403);
      }
      const params: Record<string, string> = Object.create(null);
      for (const [key, value] of Object.entries(req.query as Record<string, unknown>)) {
        if (typeof value !== "string") throw new ApiError("AUTH_FAILED", "Invalid callback", 403);
        params[key] = value;
      }

      // State must match what we issued — prevents injection/replay.
      if (params.state !== flow.state) {
        throw new ApiError("AUTH_FAILED", "State mismatch", 403);
      }

      if (!params.code || Object.hasOwn(params, "error")) {
        throw new ApiError("AUTH_FAILED", "Invalid authorization response", 403);
      }
      let claims;
      try {
        claims = await oidc.completeLogin(flow, params);
      } catch {
        logger.error(
          { requestId: req.id },
          "OIDC token validation failed",
        );
        throw new ApiError("AUTH_FAILED", "OIDC token validation failed", 403);
      }

      const revision = policyRevision(config);
      const outcome = await findOrCreateUser(db, claims, {
        revision,
        login: true,
        allowedGroups: parseCsvList(config.vpnAllowedGroups),
        roleMap: parseRoleMap(config.groupRoleMap),
      });

      if (!outcome.decision.allowed) {
        const code =
          outcome.decision.reason === "IDENTITY_INACTIVE"
            ? ("IDENTITY_INACTIVE" as ErrorCode)
            : outcome.decision.reason === "LOCALLY_BLOCKED"
              ? ("LOCALLY_BLOCKED" as ErrorCode)
              : ("NO_VPN_GROUP" as ErrorCode);
        throw new ApiError(
          code,
          "VPN access is not granted for your account",
          403,
        );
      }

      const session = await createSession(db, outcome.userId, config.sessionTtlSeconds, {
        revision, created: outcome.created, matchedGroup: outcome.decision.matchedGroup,
      });
      reply.cookie(config.cookieName, session.id, {
        httpOnly: true,
        secure: cookieSecure(config),
        sameSite: "lax",
        maxAge: config.sessionTtlSeconds,
        path: "/",
      });
      reply.redirect(config.postLoginRedirect, 302);
    },
  );

  app.post("/auth/logout", async (req, reply) => {
    const raw = req.cookies[config.cookieName];
    if (!raw) {
      reply.clearCookie(config.cookieName, { path: "/" });
      return reply.code(204).send();
    }

    const session = await getSession(db, raw, policyRevision(config));
    if (session === null) {
      reply.clearCookie(config.cookieName, { path: "/" });
      return reply.code(204).send();
    }

    // Mutating endpoint => CSRF check against the session token.
    const header = req.headers["x-csrf-token"];
    const provided = Array.isArray(header) ? header[0] : header;
    if (!provided || !csrfMatches(provided, session.csrfToken)) {
      throw new ApiError("CSRF_FAILED", "CSRF token missing or invalid", 403);
    }

    await db.$transaction(async tx => {
      const deleted = await tx.session.deleteMany({ where: { id: session.sessionId } });
      if (deleted.count) await recordAudit(tx, {
        actorType: "user", actorId: String(session.userId), action: "auth.logout", success: true,
      });
    });

    reply.clearCookie(config.cookieName, { path: "/" });
    return reply.code(204).send();
  });
}
