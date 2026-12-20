import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppDeps } from "../app.js";
import { callbackPath } from "../auth/flow.js";
import { providers, parseCsvList } from "../config.js";
import { ApiError } from "../errors.js";
import { makeCsrfGuard, makeRoleGuard, type makeSessionGuard } from "../plugins/session-guard.js";
import { recordAudit } from "../services/audit.js";
import { preferences, preference, protectedLogin, registration } from "../services/provider-preferences.js";

const input = z.object({
  id: z.string().max(48), revision: z.string().min(1).max(64), paused: z.boolean(),
  label: z.string().trim().max(64).regex(/^[^<>\p{Cc}\p{Cf}]*$/u),
}).strict();

export function idpRoutes(app: FastifyInstance, { config, db, directories }: AppDeps, guard: ReturnType<typeof makeSessionGuard>) {
  const entries = providers(config);
  const preHandler = [guard, makeRoleGuard(["ADMIN"])];
  const path = "/api/admin/idp";
  app.get(path, { preHandler }, async req => {
    const session = await db.session.findUniqueOrThrow({ where: { id: req.sessionId! },
      select: { sourceIssuer: true, user: { select: { issuer: true } } } });
    const prefs = await preferences(db, entries);
    return { providers: entries.map((p, index) => {
      const directory = directories?.clients.get(p.oidcIssuerUrl)?.kind;
      const issuer = new URL(p.oidcIssuerUrl);
      return {
        ...prefs[index], issuer: issuer.origin + issuer.pathname,
        callback: new URL(callbackPath(p.id), config.publicUrl).href,
        canPause: !protectedLogin(p) && p.oidcIssuerUrl !== session.user.issuer && p.oidcIssuerUrl !== session.sourceIssuer,
        linkOnly: !!p.linkOnly, directory: directory ?? null,
        directoryReady: !!directory && !!directories?.clients.has(config.oidcIssuerUrl),
        confidential: !!p.oidcClientSecret, groupCount: parseCsvList(p.vpnAllowedGroups).length,
      };
    }) };
  });
  app.post(path, { preHandler: [...preHandler, makeCsrfGuard()],
    config: { rateLimit: { max: config.rateLimitStrictMax } } }, async req => {
    const command = input.safeParse(req.body).data;
    const p = entries.find(entry => entry.id === command?.id);
    if (!command || !p) throw new ApiError("INVALID_REQUEST", "Invalid login settings", 400);
    const actor = req.user!.id;
    const key = registration(p);
    return db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${actor} FOR UPDATE`;
      const session = await tx.session.findFirst({ where: { id: req.sessionId!, userId: actor,
        expiresAt: { gt: new Date() }, user: { role: "ADMIN", enabledByPolicy: true, adminBlocked: false } },
        select: { sourceIssuer: true, user: { select: { issuer: true } } } });
      if (!session || (command.paused && (protectedLogin(p) || p.oidcIssuerUrl === session.user.issuer ||
          p.oidcIssuerUrl === session.sourceIssuer))) throw new ApiError("FORBIDDEN", "Protected login", 403);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
      const where = { registration: key };
      const current = preference(p, await tx.providerPreference.findUnique({ where }));
      if (current.revision !== command.revision) throw new ApiError("CONFLICT", "Provider changed", 409);
      const data = { label: command.label, paused: command.paused, revision: randomUUID() };
      await tx.providerPreference.upsert({ where, create: { ...where, ...data }, update: data });
      if (data.paused) await tx.authFlow.deleteMany({ where: {
        issuer: p.oidcIssuerUrl, clientId: p.oidcClientId, linkContext: { equals: Prisma.DbNull },
      } });
      await recordAudit(tx, { actorType: "admin", actorId: String(actor), action: "idp.update",
        targetType: "provider", targetId: p.id, success: true,
        metadata: { paused: data.paused, wasPaused: current.paused, labelChanged: current.label !== data.label } });
      return { id: p.id, revision: data.revision };
    });
  });
}
