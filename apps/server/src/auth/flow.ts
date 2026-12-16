import type { FastifyInstance } from "fastify";
import type { AppConfig } from "../config.js";
import { cookieSecure, parseCsvList, parseRoleMap } from "../config.js";
import type { ClaimsView } from "../types.js";

export interface OidcFlow {
  state: string;
  nonce: string;
  codeVerifier: string;
  authorizationUrl: string;
  redirectUri: string;
  createdAt: number;
}

export interface OidcService {
  beginLogin(): Promise<{ authorizationUrl: string; flow: OidcFlow }>;
  /**
   * Validates the token response end-to-end (signature via JWKS, iss,
   * aud, exp/nbf + clock skew, nonce) and returns normalised claims.
   * Throws on any validation failure — no silent fallbacks.
   */
  completeLogin(
    flow: OidcFlow,
    params: Record<string, string>,
  ): Promise<ClaimsView>;
}

export function encodeFlow(flow: OidcFlow): string {
  return Buffer.from(JSON.stringify(flow), "utf8").toString("base64url");
}

export function decodeFlow(raw: string): OidcFlow | null {
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (
      typeof parsed?.state !== "string" ||
      typeof parsed?.nonce !== "string" ||
      typeof parsed?.codeVerifier !== "string" ||
      typeof parsed?.authorizationUrl !== "string" ||
      typeof parsed?.redirectUri !== "string" ||
      typeof parsed?.createdAt !== "number"
    ) {
      return null;
    }
    return parsed as OidcFlow;
  } catch {
    return null;
  }
}