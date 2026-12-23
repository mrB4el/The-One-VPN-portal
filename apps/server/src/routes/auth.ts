import { requireLogin } from "../services/provider-preferences.js";
import { createOidcRegistry } from "../providers/oidc/registry.js";
import { policyRevision, policyRevisions } from "../services/policy.js";
import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../app.js";
import { ApiError, type ErrorCode } from "../errors.js";
import { callbackPath, consumeFlow, storeFlow, FLOW_TTL_SECONDS } from "../auth/flow.js";
import {
  createSession,
  getSession,
  logoutSession,
  csrfMatches,
} from "../services/session.js";
import { directoryLogin } from "../services/directory-poll.js";
import { providers, cookieSecure, parseCsvList, parseRoleMap } from "../config.js";

import { linkRoutes } from "./link.js";
import { alternateLogin } from "../services/link.js";

const FLOW_COOKIE = "portal_flow";

/**
 * OIDC login/logout (§11). Authorization Code + PKCE; the flow state
 * lives in PostgreSQL. The cookie contains only an opaque HttpOnly handle.
 */
export async function authRoutes(
  app: FastifyInstance,
  deps: AppDeps,
  modules: import("../providers/panels/modules.js").PanelModules,
): Promise<void> {
  const { config, db, logger } = deps;
  const entries = providers(config).map(p => ({...p,directoryKind:deps.directories?.clients.get(p.oidcIssuerUrl)?.kind}));
  const registry = createOidcRegistry(entries.map(p => ({id:p.id, kind:"generic", config:p})), logger);
  const service = (id: string) => id === "default" && deps.oidc ? deps.oidc : registry.get(id);
  const linkCallback = entries.length ? linkRoutes(app,deps,service) : undefined;
  if (!entries.length) app.get("/api/providers", async () => ({ providers: [] }));
  const revisions = policyRevisions(config);
  const strictRateLimit = { max: config.rateLimitStrictMax };

  app.get(
    "/auth/login",
    { config: { rateLimit: strictRateLimit } },
    async (req, reply) => {
      const { provider = "default" } = req.query as {provider?: unknown};
      const selected = entries.find(p => p.id === provider);
      if (!selected) throw new ApiError("INVALID_REQUEST", "Unknown identity provider", 400);
      await requireLogin(db, selected);
      const { authorizationUrl, flow } = await service(selected.id).beginLogin();
      reply.cookie(FLOW_COOKIE, await storeFlow(db, selected, flow), {
        httpOnly: true,
        secure: cookieSecure(config),
        sameSite: "lax",
        maxAge: FLOW_TTL_SECONDS,
        path: "/",
      });
      reply.redirect(authorizationUrl, 302);
    },
  );

  for (const selected of entries) app.get(
    callbackPath(selected.id),
    { config: { rateLimit: strictRateLimit } },
    async (req, reply) => {
      const raw = req.cookies[FLOW_COOKIE];
      reply.clearCookie(FLOW_COOKIE, { path: "/", secure: cookieSecure(config) });
      const flow = await consumeFlow(db, selected, raw);
      if (!flow) {
        throw new ApiError("AUTH_FAILED", "Login flow expired or missing", 403);
      }
      if (!flow.link) await requireLogin(db, selected);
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
        claims = await service(selected.id).completeLogin(flow, params);
        if (claims.issuer !== selected.oidcIssuerUrl) throw new Error("Issuer mismatch");
      } catch {
        logger.error(
          { requestId: req.id },
          "OIDC token validation failed",
        );
        throw new ApiError("AUTH_FAILED", "OIDC token validation failed", 403);
      }

      if (flow.link) return linkCallback!(req,reply,flow,claims);
      const revision = policyRevision(selected.linkOnly ? entries[0]! : selected);
      const secondary = selected.linkOnly ? await alternateLogin(db,deps.directories,claims,config.oidcIssuerUrl,revision) : undefined;
      const outcome = secondary ?? await directoryLogin(db, claims, {
        revision,
        login: true,
        allowedGroups: parseCsvList(selected.vpnAllowedGroups),
        roleMap: parseRoleMap(selected.groupRoleMap),
      }, deps.directories);

      if (outcome.decision.reason === "PROFILE_DISABLED") {
        reply.clearCookie(config.cookieName, { path:"/", secure:cookieSecure(config) });
        throw new ApiError("PROFILE_DISABLED", "Profile disabled", 403);
      }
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
        planLogin: modules.planLogin, provider: selected, revision, sourceRevision: secondary ? policyRevision(selected) : undefined,
        alternate:secondary?.alternate, created: outcome.created, matchedGroup: outcome.decision.matchedGroup,
      });
      reply.cookie(config.cookieName, session.id, {
        httpOnly: true,
        secure: cookieSecure(config),
        sameSite: "lax",
        maxAge: Math.max(1,Math.ceil((+session.expiresAt-Date.now())/1000)),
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

    const session = await getSession(db, raw, revisions);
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

    // Serialize with owner-locked writers (REVIEW-003 №6).
    await logoutSession(db, session.sessionId, session.userId);

    reply.clearCookie(config.cookieName, { path: "/" });
    return reply.code(204).send();
  });
}
