import * as client from "openid-client";
import type { Logger } from "pino";
import type { AppConfig } from "../../config.js";
import type { ClaimsView } from "../../types.js";
import { callbackPath } from "../../auth/flow.js";
import type { CallbackFlow, OidcFlow, OidcService } from "../../auth/flow.js";

export type OidcConfig = Pick<AppConfig, "oidcIssuerUrl" | "oidcClientId" | "oidcClientSecret" |
  "oidcAllowInsecure" | "oidcGroupsClaim" | "oidcScopes" | "publicUrl"> & {id?: string; directoryKind?: "authentik" | "graph"};
import { objectId } from "../directory/client.js";

/**
 * OIDC Authorization Code + PKCE service (openid-client v6).
 *
 * - Discovery runs once and is cached; a failed discovery is NOT cached
 *   (§16: no silent fallbacks — errors surface to the caller).
 * - completeLogin delegates every token check (JWKS signature, iss, aud,
 *   exp/nbf with clock skew, nonce) to the library and normalises the ID
 *   token claims into a ClaimsView. Any validation failure throws.
 *
 * Plaintext-HTTP IdP communication is possible only through the explicit
 * OIDC_ALLOW_INSECURE opt-in; the default stays HTTPS-only (§16).
 */
export function createOidcService(cfg: OidcConfig, logger: Logger): OidcService {
  let configurationPromise: Promise<client.Configuration> | null = null;

  async function getConfiguration(): Promise<client.Configuration> {
    if (configurationPromise !== null) {
      return configurationPromise;
    }

    const clientAuthentication =
      cfg.oidcClientSecret !== ""
        ? client.ClientSecretPost(cfg.oidcClientSecret)
        : client.None();

    // openid-client exposes plaintext-HTTP support as an *execute extension*
    // (client.allowInsecureRequests), not a symbol-keyed option. Including it
    // in `execute` both lifts the discovery protocol gate and arms the
    // resulting Configuration for subsequent token/JWKS requests. Only when
    // the operator explicitly opts in; the default stays HTTPS-only (§16).
    // Defense-in-depth (2026-12-16): always arm non-repudiation so the ID
    // token's JWS signature is verified against the IdP's JWKS on every login.
    // The OIDC spec (3.1.3.7.6) permits relying on TLS alone in the
    // authorization code flow; this portal does not rely on that - a forged
    // token is rejected regardless of transport. Requires `jwks_uri` in the
    // discovery document (all major IdPs expose it).
    const executeExtensions: Array<(config: client.Configuration) => void> = [];
    if (cfg.oidcAllowInsecure === true) {
      executeExtensions.push(client.allowInsecureRequests);
    }
    executeExtensions.push(client.enableNonRepudiationChecks);

    const discoveryOptions = { execute: executeExtensions };

    const promise = client.discovery(
      new URL(cfg.oidcIssuerUrl),
      cfg.oidcClientId,
      undefined,
      clientAuthentication,
      discoveryOptions,
    ).then(configuration => {
      // Validate before sharing the discovery promise with concurrent login starts.
      const metadata = configuration.serverMetadata();
      const keys = metadata.jwks_uri && URL.parse(metadata.jwks_uri);
      if (!keys || keys.username || keys.password || keys.hash ||
          (keys.protocol !== "https:" && !(cfg.oidcAllowInsecure && keys.protocol === "http:" && keys.origin === new URL(cfg.oidcIssuerUrl).origin))) {
        logger.error("OIDC discovery has no usable jwks_uri");
        throw new Error("Invalid OIDC metadata");
      }
      return configuration;
    });

    configurationPromise = promise;

    try {
      const config = await promise;
      if (cfg.oidcAllowInsecure === true) {
        logger.warn(
          "OIDC_ALLOW_INSECURE is enabled: plaintext-HTTP IdP traffic is permitted; use for local/test IdPs only",
        );
      }
      return config;
    } catch (err) {
      // Never cache a failed discovery; the next login attempt retries.
      configurationPromise = null;
      throw err;
    }
  }

  return {
    async beginLogin(fresh = false): Promise<{ authorizationUrl: string; flow: OidcFlow }> {
      const config = await getConfiguration();

      const state = client.randomState();
      const nonce = client.randomNonce();
      const codeVerifier = client.randomPKCECodeVerifier();
      const codeChallenge = await client.calculatePKCECodeChallenge(codeVerifier);

      const redirectUri = new URL(callbackPath(cfg.id), cfg.publicUrl).toString();

      const authorizationUrl = client.buildAuthorizationUrl(config, {
        redirect_uri: redirectUri,
        scope: cfg.oidcScopes,
        ...(fresh && {prompt:"login",max_age:"0"}),
        state,
        nonce,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
      });

      const flow: OidcFlow = {
        state,
        nonce,
        codeVerifier,
        authorizationUrl: authorizationUrl.toString(),
        redirectUri,
        createdAt: Date.now(),
      };

      return { authorizationUrl: authorizationUrl.toString(), flow };
    },

    async completeLogin(
      flow: CallbackFlow,
      params: Record<string, string>,
    ): Promise<ClaimsView> {
      const config = await getConfiguration();

      // Rebuild the authorization response URL: the library extracts `code`
      // from it and cross-checks `state` against `checks.expectedState`.
      const currentUrl = new URL(flow.redirectUri);
      for (const [key, value] of Object.entries(params)) {
        currentUrl.searchParams.set(key, value);
      }

      const tokenResponse = await client.authorizationCodeGrant(config, currentUrl, {
        pkceCodeVerifier: flow.codeVerifier,
        expectedState: flow.state,
        expectedNonce: flow.nonce,
      });

      const idToken = tokenResponse.claims();
      if (idToken === undefined) {
        throw new Error("Token response contained no ID token");
      }

      const subject = idToken.sub;
      if (typeof subject !== "string" || subject.length === 0) {
        throw new Error("ID token is missing the `sub` claim");
      }

      const issuer = idToken.iss;
      if (typeof issuer !== "string" || issuer.length === 0) {
        throw new Error("ID token is missing the `iss` claim");
      }

      const token = idToken as Record<string, unknown>;
      const key = cfg.oidcGroupsClaim;
      const raw = token[key];
      const names = token._claim_names;
      const overage = token.hasgroups === true ||
        (typeof names === "object" && names !== null && Object.hasOwn(names, key));
      const list: unknown[] | undefined = Array.isArray(raw)
        ? raw : typeof raw === "string" ? [raw] : undefined;
      const complete = !overage && list?.every(
        (value): value is string => typeof value === "string" && value.trim().length > 0,
      );
      const groups = complete && list ? list : [];

      // A freshly validated ID token implies an active identity; deactivation
      // and removals are handled by reconciliation (Phase 4), not here.
      const active = true;

      const displayName =
        typeof idToken.name === "string" && idToken.name.length > 0
          ? idToken.name
          : subject;
      // Keep the raw name claim distinct from the subject fallback so the
      // link hint can never compare a subject against a display name.
      const nameClaim =
        typeof idToken.name === "string" && idToken.name.length > 0
          ? idToken.name
          : undefined;

      const email =
        typeof idToken.email === "string" && idToken.email.length > 0
          ? idToken.email
          : undefined;

      const externalId = cfg.directoryKind ? objectId(cfg.directoryKind,
        cfg.directoryKind === "graph" ? idToken.oid : idToken.ak_pk) : undefined;
      return { issuer, subject, externalId, emailVerified:idToken.email_verified === true,
        authTime:typeof idToken.auth_time === "number" ? idToken.auth_time : undefined, displayName, name: nameClaim, email, groups, groupsComplete: complete === true, active };
    },
  };
}
