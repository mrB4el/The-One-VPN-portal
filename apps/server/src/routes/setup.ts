import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppDeps } from "../app.js";
import { callbackPath } from "../auth/flow.js";
import { cookieSecure, LOCAL_ISSUER, LOCAL_REVISION } from "../config.js";
import { ApiError } from "../errors.js";
import { makeCsrfGuard, makeRoleGuard, type makeSessionGuard } from "../plugins/session-guard.js";
import { recordAudit } from "../services/audit.js";
import { createSession } from "../services/session.js";
import { adminIdentity, authenticate, passwordDigest, sealSecret, settingsSchema } from "../services/setup.js";

const credentials = z.object({ username: z.literal("admin"), password: z.string().min(1).max(256) }).strict();
const input = z.object({ revision: z.number().int().nonnegative(), settings: settingsSchema,
  clientSecret: z.string().max(4096).default(""), clearSecret: z.boolean().default(false) }).strict();

export function setupRoutes(app: FastifyInstance, { db, config }: AppDeps, guard: ReturnType<typeof makeSessionGuard>) {
  const limit = { rateLimit: { max: Math.min(config.rateLimitStrictMax, 8) } };
  let pending = 0;
  app.post("/auth/local", { config: limit, bodyLimit: 4096 }, async (req, reply) => {
    const origin = req.headers.origin;
    if (!origin || (origin !== new URL(config.publicUrl).origin && origin !== config.corsOrigin))
      throw new ApiError("LOGIN_ORIGIN_MISMATCH", "Invalid login origin", 403);
    if (req.headers["content-type"]?.split(";")[0] !== "application/json")
      throw new ApiError("FORBIDDEN", "Invalid login content type", 403);
    if (pending >= 2) throw new ApiError("RATE_LIMITED", "Busy", 429, true);
    const data = credentials.safeParse(req.body);
    pending++;
    try {
      const actor = data.success && await authenticate(db, data.data.password);
      if (!actor) {
        await recordAudit(db, { actorType: "system", action: "auth.local.denied", success: false });
        throw new ApiError("FORBIDDEN", "Login failed", 403);
      }
      const session = await createSession(db, actor.id, Math.min(config.sessionTtlSeconds, 3600),
        { verifiedHash: actor.passwordHash!, revision: LOCAL_REVISION, created: false, matchedGroup: null });
      reply.cookie(config.cookieName, session.id, { path: "/", sameSite: "lax", httpOnly: true,
        secure: cookieSecure(config), expires: session.expiresAt });
      return { ok: true };
    } finally { pending--; }
  });

  const path = "/api/admin/oidc";
  const preHandler = [guard, makeRoleGuard(["ADMIN"])];
  const passwordInput = z.object({ currentPassword: z.string().min(1).max(256),
    newPassword: z.string().max(256).refine(p => p.trim().length >= 16) }).strict();
  app.post("/api/admin/password", { preHandler: [...preHandler, makeCsrfGuard()], config: limit, bodyLimit: 8192 }, async (req, reply) => {
    const data = passwordInput.safeParse(req.body).data;
    if (!data || data.currentPassword === data.newPassword) throw new ApiError("INVALID_REQUEST", "Invalid password change", 400);
    const userId = req.user!.id;
    const session = { id: req.sessionId!, userId, sourceIssuer: LOCAL_ISSUER };
    if (!await db.session.count({ where: session })) throw new ApiError("FORBIDDEN", "Local login required", 403);
    if (pending >= 2) throw new ApiError("RATE_LIMITED", "Busy", 429, true);
    pending++;
    try {
      const actor = await authenticate(db, data.currentPassword);
      if (!actor || actor.id !== userId) {
        await recordAudit(db, {actorType:"admin", actorId:String(userId), action:"auth.password.change", success:false});
        throw new ApiError("FORBIDDEN", "Password change rejected", 403);
      }
      const passwordHash = await passwordDigest(data.newPassword);
      await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
        if (!await tx.session.count({ where: { ...session, expiresAt: {gt:new Date()}, user: {
          ...adminIdentity, role:"ADMIN", status:"ACTIVE", enabledByPolicy:true, adminBlocked:false } } }))
          throw new ApiError("FORBIDDEN", "Local login required", 403);
        const changed = await tx.portalSetup.updateMany({where:{id:1,passwordHash:actor.passwordHash},data:{passwordHash}});
        if (!changed.count) throw new ApiError("CONFLICT", "Password changed", 409);
        await tx.session.deleteMany({where:{userId}});
        await recordAudit(tx,{actorType:"admin",actorId:String(userId),action:"auth.password.change",success:true});
      });
      reply.clearCookie(config.cookieName, { path:"/", secure:cookieSecure(config) });
      return reply.code(204).send();
    } finally { pending--; }
  });
  const environment = !!config.oidcIssuerUrl && config.databaseOidcRevision === undefined;
  app.get(path, { preHandler }, async req => {
    if (environment) return { source: "environment" };
    if (!await db.session.count({ where: { id: req.sessionId!, sourceIssuer: LOCAL_ISSUER } }))
      return { source: "localOnly" };
    const row = await db.portalSetup.findUniqueOrThrow({ where: { id: 1 } });
    return { source: "database", revision: row.revision, settings: row.settings && settingsSchema.parse(row.settings),
      pending: row.revision !== (config.databaseOidcRevision ?? 0), hasSecret: !!row.secret,
      canEncrypt: !!config.subscriptionKeyHex, callback: new URL(callbackPath("default"), config.publicUrl).href };
  });
  app.post(path, { preHandler: [...preHandler, makeCsrfGuard()], config: limit }, async req => {
    if (environment) throw new ApiError("FORBIDDEN", "Managed in environment", 403);
    const data = input.safeParse(req.body);
    if (!data.success) throw new ApiError("INVALID_REQUEST", "Invalid OIDC settings", 400);
    const { revision, settings, clientSecret, clearSecret } = data.data;
    if ((clientSecret && (!config.subscriptionKeyHex || clearSecret)) ||
        config.extraProviders.some(p => new URL(p.oidcIssuerUrl).href === new URL(settings.issuer).href))
      throw new ApiError("INVALID_REQUEST", "Invalid OIDC credentials or issuer", 400);
    const actor = req.user!.id;
    return db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${actor} FOR UPDATE`;
      if (!await tx.session.count({ where: { id: req.sessionId!, userId: actor, sourceIssuer: LOCAL_ISSUER,
        expiresAt: { gt: new Date() }, user: { ...adminIdentity, role: "ADMIN", enabledByPolicy: true, adminBlocked: false } } }))
        throw new ApiError("FORBIDDEN", "Local admin required", 403);
      const old = await tx.portalSetup.findUniqueOrThrow({ where: { id: 1 } });
      const prev = old.settings && settingsSchema.parse(old.settings);
      const keep = prev && prev.issuer === settings.issuer && prev.clientId === settings.clientId && !clearSecret;
      const secret = clientSecret ? sealSecret(config.subscriptionKeyHex!, settings, clientSecret) : keep ? old.secret : null;
      const result = await tx.portalSetup.updateMany({ where: { id: 1, revision },
        data: { revision: { increment: 1 }, settings, secret } });
      if (!result.count) throw new ApiError("CONFLICT", "Settings changed", 409);
      await recordAudit(tx, { actorType: "admin", actorId: String(actor), action: "oidc.configure",
        targetType: "provider", targetId: "default", success: true, metadata: { revision: revision + 1 } });
      return { revision: revision + 1 };
    });
  });
}
