import { z } from "zod";
import type { Role } from "./types.js";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().max(65535).default(8080),
  HOST: z.string().default("0.0.0.0"),
  LOG_LEVEL: z.string().default("info"),

  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),

  PUBLIC_URL: z.string().url().default("http://localhost:8080"),
  OIDC_ISSUER_URL: z.string().url(),
  OIDC_CLIENT_ID: z.string().min(1),
  // Empty (default) => public client using PKCE; set a value for
  // confidential clients. Never committed anywhere.
  OIDC_CLIENT_SECRET: z.string().default(""), // empty => public client (PKCE)
  OIDC_SCOPES: z.string().default("openid profile email"),
  // Claim name carrying group membership (IdPs differ: "groups", etc.).
  OIDC_GROUPS_CLAIM: z.string().default("groups"),
  // Explicit opt-in for plaintext-HTTP IdPs (local fake IdPs in tests
  // only). Unset/false => HTTPS-only enforcement stays on.
  OIDC_ALLOW_INSECURE: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === "true")),
  // Where the browser goes after a successful login.
  POST_LOGIN_REDIRECT: z.string().default("/me"),

  // Comma-separated IdP groups that grant VPN access. Empty => fail closed.
  VPN_ALLOWED_GROUPS: z.string().default(""),
  // "group:role,another:role" — maps IdP groups to portal roles.
  GROUP_ROLE_MAP: z.string().default(""),

  SESSION_TTL_SECONDS: z.coerce.number().int().positive().default(86400),
  COOKIE_NAME: z.string().default("portal_session"),
  COOKIE_SECURE: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === "true")),

  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  RATE_LIMIT_GLOBAL_MAX: z.coerce.number().int().positive().default(100),
  RATE_LIMIT_STRICT_MAX: z.coerce.number().int().positive().default(20),
  BODY_LIMIT_BYTES: z.coerce.number().int().positive().default(262144),
});

/**
 * Portal configuration in camelCase for consumers. Environment variable
 * names stay UPPER_SNAKE; loadConfig maps them once, here.
 */
export interface AppConfig {
  nodeEnv: "development" | "test" | "production";
  port: number;
  host: string;
  logLevel: string;
  databaseUrl: string;
  publicUrl: string;
  oidcIssuerUrl: string;
  oidcClientId: string;
  oidcClientSecret: string;
  oidcScopes: string;
  oidcGroupsClaim: string;
  /** Explicit opt-in for plaintext-HTTP IdPs (fake IdPs in tests only). */
  oidcAllowInsecure: boolean | undefined;
  postLoginRedirect: string;
  vpnAllowedGroups: string;
  groupRoleMap: string;
  sessionTtlSeconds: number;
  cookieName: string;
  cookieSecure: boolean | undefined;
  corsOrigin: string;
  rateLimitGlobalMax: number;
  rateLimitStrictMax: number;
  bodyLimitBytes: number;
}

/** "OIDC_ISSUER_URL" -> "oidcIssuerUrl" */
function toCamelKey(key: string): string {
  const [head, ...rest] = key.split("_");
  return (
    (head ?? "").toLowerCase() +
    rest
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
      .join("")
  );
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n  ");
    throw new Error(`Invalid configuration:\n  ${issues}`);
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed.data)) {
    out[toCamelKey(key)] = value;
  }
  return out as unknown as AppConfig;
}

export function parseCsvList(value: string): string[] {
  return value
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
}

export function parseRoleMap(value: string): Record<string, Role> {
  const map: Record<string, Role> = {};
  for (const entry of parseCsvList(value)) {
    const idx = entry.indexOf(":");
    if (idx <= 0) continue;
    const group = entry.slice(0, idx).trim();
    const role = entry.slice(idx + 1).trim().toUpperCase();
    if (role === "USER" || role === "OPERATOR" || role === "ADMIN") {
      map[group] = role as Role;
    }
  }
  return map;
}

export function cookieSecure(cfg: AppConfig): boolean {
  return cfg.cookieSecure ?? cfg.nodeEnv === "production";
}
