import type { FastifyReply, FastifyRequest } from "fastify";
import type { PrismaClient } from "@prisma/client";
import type { Role } from "../types.js";
import { ApiError } from "../errors.js";
import { getSession, csrfMatches } from "../services/session.js";

/** Attaches the session user to the request; 401 when absent/expired. */
export function makeSessionGuard(
  db: PrismaClient,
  cookieName: string,
  revision: ReadonlyMap<string,string>,
) {
  return async function sessionGuard(
    req: FastifyRequest,
    _reply: FastifyReply,
  ): Promise<void> {
    const cookie = req.cookies[cookieName];
    if (!cookie) {
      throw new ApiError("SESSION_REQUIRED", "Authentication required", 401);
    }
    const session = await getSession(db, cookie, revision);
    if (!session) {
      throw new ApiError("SESSION_EXPIRED", "Session is invalid or expired", 401);
    }
    req.user = {
      id: session.userId,
      displayName: session.displayName,
      email: session.email,
      role: session.role as Role,
      status: session.status,
    };
    req.sessionId = session.sessionId;
    req.csrfToken = session.csrfToken;
  };
}

/** Requires one of the given roles (RBAC §5). */
export function makeRoleGuard(roles: Role[]) {
  return async function roleGuard(
    req: FastifyRequest,
    _reply: FastifyReply,
  ): Promise<void> {
    const user = req.user;
    if (user === undefined || !roles.includes(user.role)) {
      throw new ApiError("FORBIDDEN", "Operator or admin role required", 403);
    }
  };
}

/** Synchronizer-token CSRF check for mutating endpoints. */
export function makeCsrfGuard() {
  return async function csrfGuard(
    req: FastifyRequest,
    _reply: FastifyReply,
  ): Promise<void> {
    const header = req.headers["x-csrf-token"];
    const provided = Array.isArray(header) ? header[0] : header;
    if (!provided || req.csrfToken === undefined) {
      throw new ApiError("CSRF_FAILED", "CSRF token missing", 403);
    }
    if (!csrfMatches(provided, req.csrfToken)) {
      throw new ApiError("CSRF_FAILED", "CSRF token invalid", 403);
    }
  };
}
