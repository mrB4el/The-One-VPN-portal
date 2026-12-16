import { createHash, randomBytes } from "node:crypto";
import type { AuthFlow, PrismaClient } from "@prisma/client";
import type { AppConfig } from "../config.js";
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
    flow: CallbackFlow,
    params: Record<string, string>,
  ): Promise<ClaimsView>;
}

export type CallbackFlow = Pick<OidcFlow, "state" | "nonce" | "codeVerifier" | "redirectUri">;
export const FLOW_TTL_SECONDS = 600;
type Binding = Pick<AppConfig, "oidcIssuerUrl" | "oidcClientId" | "publicUrl">;
const digest = (handle: string) => createHash("sha256").update(handle).digest("hex");

export async function storeFlow(db: PrismaClient, cfg: Binding, flow: CallbackFlow) {
  const handle = randomBytes(32).toString("base64url");
  const { state, nonce, codeVerifier, redirectUri } = flow;
  await db.authFlow.create({data: {
    id: digest(handle), issuer: cfg.oidcIssuerUrl, clientId: cfg.oidcClientId,
    state, nonce, codeVerifier, redirectUri,
    expiresAt: new Date(Date.now() + FLOW_TTL_SECONDS * 1000),
  }});
  return handle;
}

export async function consumeFlow(db: PrismaClient, cfg: Binding, handle?: string): Promise<CallbackFlow | null> {
  if (!handle || !/^[A-Za-z0-9_-]{43}$/.test(handle)) return null;
  // One statement, committed before exchange. Even failed callbacks burn the handle.
  const [row] = await db.$queryRaw<AuthFlow[]>`
    DELETE FROM "AuthFlow" WHERE id = ${digest(handle)} RETURNING *`;
  if (!row || row.expiresAt.getTime() <= Date.now() || row.issuer !== cfg.oidcIssuerUrl ||
      row.clientId !== cfg.oidcClientId || row.redirectUri !== new URL("/auth/callback", cfg.publicUrl).href) return null;
  const { state, nonce, codeVerifier, redirectUri } = row;
  return { state, nonce, codeVerifier, redirectUri };
}
