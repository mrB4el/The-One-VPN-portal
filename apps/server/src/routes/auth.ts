import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../app.js";
import { ApiError, type ErrorCode } from "../errors.js";
import { decodeFlow, encodeFlow, type OidcService } from "../auth/flow.js";
import {
  createSession,
  getSession,
  destroySession,
  csrfMatches,
} from "../services/session.js";
import { findOrCreateUser } from "../services/identity.js";
import { recordAudit } from "../services/audit.js";
import { cookieSecure, parseCsvList, parseRoleMap } from "../config.js";

const FLOW_COOKIE = "portal_flow";
const FLOW_TTL_SECONDS = 600;

/**
 * OIDC login/logout (§11). Authorization Code + PKCE; the flow state
 * (state/nonce/verifier) lives in a short-lived HttpOnly cookie and is
 * never exposed to the frontend.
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
      reply.cookie(FLOW_COOKIE, encodeFlow(flow), {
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
      const flow = raw ? decodeFlow(raw) : null;
      if (
        flow === null ||
        Date.now() - flow.createdAt > FLOW_TTL_SECONDS * 1000
      ) {
        throw new ApiError("AUTH_FAILED", "Login flow expired or missing", 403);
      }

      const query = req.query as Record<string, unknown>;
      const params: Record<string, string> = {};
      for (const [key, value] of Object.entries(query)) {
        params[key] = Array.isArray(value)
          ? String(value[0])
          : String(value ?? "");
      }

      // State must match what we issued — prevents injection/replay.
      if (params.state !== flow.state) {
        throw new ApiError("AUTH_FAILED", "State mismatch", 403);
      }

      let claims;
      try {
        claims = await oidc.completeLogin(flow, params);
      } catch (err) {
        logger.error(
          { err, requestId: req.id },
          "OIDC token validation failed",
        );
        throw new ApiError("AUTH_FAILED", "OIDC token validation failed", 403);
      }

      reply.clearCookie(FLOW_COOKIE, { path: "/" });

      const outcome = await findOrCreateUser(db, claims, {
        allowedGroups: parseCsvList(config.vpnAllowedGroups),
        roleMap: parseRoleMap(config.groupRoleMap),
      });

      const allowed = outcome.decision.allowed;
      await recordAudit(db, {
        actorType: "user",
        actorId: String(outcome.userId),
        action: allowed ? "auth.login" : "auth.login.denied",
        targetType: "user",
        targetId: String(outcome.userId),
        success: allowed,
        metadata: {
          created: outcome.created,
          matchedGroup: outcome.decision.matchedGroup,
          reason: outcome.decision.reason,
        },
      });

      if (!allowed) {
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

      const session = await createSession(db, outcome.userId, config.sessionTtlSeconds);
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

    const session = await getSession(db, raw);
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

    await destroySession(db, session.sessionId);
    await recordAudit(db, {
      actorType: "user",
      actorId: String(session.userId),
      action: "auth.logout",
      success: true,
    });

    reply.clearCookie(config.cookieName, { path: "/" });
    return reply.code(204).send();
  });
}