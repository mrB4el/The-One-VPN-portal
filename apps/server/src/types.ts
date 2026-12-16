/** Portal RBAC roles (§5). Mirrors the Prisma `Role` enum values. */
export type Role = "USER" | "OPERATOR" | "ADMIN";

/** Stable external identity: issuer + subject (never email — it is mutable). */
export interface ExternalIdentity {
  issuer: string;
  subject: string;
}

/**
 * Normalised view of OIDC ID-token claims used by the control plane.
 * `active` defaults to true unless the IdP explicitly reports otherwise;
 * group membership is fail-closed: missing claim => empty groups => deny.
 */
export interface ClaimsView {
  issuer: string;
  subject: string;
  externalId?: string;
  displayName: string;
  /** The raw `name` claim, when the IdP actually sent one (never the subject fallback). */
  name?: string;
  email?: string;
  emailVerified?: boolean;
  authTime?: number;
  groups: string[];
  /** Only a complete snapshot may replace stored memberships or grant access. */
  groupsComplete: boolean;
  active: boolean;
}

export interface SessionUser {
  id: number;
  displayName: string;
  email: string | null;
  role: Role;
  status: string;
}

declare module "fastify" {
  interface FastifyRequest {
    user?: SessionUser;
    sessionId?: string;
    csrfToken?: string;
  }
}