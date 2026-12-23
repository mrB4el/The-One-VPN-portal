import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { AppDeps } from "../app.js";
import { ApiError } from "../errors.js";
import {
  makeCsrfGuard,
  makeRoleGuard,
  type makeSessionGuard,
} from "../plugins/session-guard.js";
import { providers, parseCsvList } from "../config.js";
import { assignmentOptions, requestAssignment, managed, settings, type Profile } from "../services/xui-policy.js";
import { XuiClient } from "../providers/panels/xui.js";
import { recordAudit } from "../services/audit.js";
import { refreshTokens, saveToken } from "../services/xui-tokens.js";

const input = settings
  .extend({
    name: z.string().trim().min(1).max(80),
    enabled: z.boolean(),
    id: z.number().int().positive().optional(),
    revision: z.string().uuid().optional(),
  })
  .strict();
const invalid = () =>
  new ApiError("INVALID_REQUEST", "Invalid panel settings", 400);
const conflict = () =>
  new ApiError("CONFLICT", "Panel changed or already assigned", 409);
export function xuiRoutes(
  app: FastifyInstance,
  { db, config, xuiFetch }: AppDeps,
  guard: ReturnType<typeof makeSessionGuard>,
) {
  const profiles = config.xuiProfiles ?? [];
  const groups = providers(config)
    .filter((p) => !p.linkOnly)
    .flatMap((p) =>
      parseCsvList(p.vpnAllowedGroups).map((group) => ({
        provider: p.id,
        group,
      })),
    );
  const preHandler = [guard, makeRoleGuard(["ADMIN"])];
  const write = {
    preHandler: [...preHandler, makeCsrfGuard()],
    config: { rateLimit: { max: config.rateLimitStrictMax } },
  };
  async function probe(p: Profile) {
    const { version, rows } = await new XuiClient(p.base, p.token, xuiFetch).inventory(
      p.guid,
    );
    const inbounds = rows
      .filter(
        (r) =>
          r.enable && r.protocol === "vless" && r.nodeId === null && r.port > 0,
      )
      .map(({ id, port }) => ({ id, port }));
    return { version, total: rows.length, inbounds };
  }
  app.get("/api/admin/xui", { preHandler }, async () => {
    const rows = await db.backend.findMany({
      where: { kind: "3xui" },
      orderBy: { id: "asc" },
    });
    const panels = rows.flatMap(({ id, name, enabled, capabilitiesJson }) => {
      const m = managed.safeParse(capabilitiesJson);
      if (!m.success) return [];
      const { guid, editorRevision, ...policy } = m.data;
      return [{ id, name, enabled, ...policy, revision: editorRevision ?? policy.revision }];
    });
    const targets = await refreshTokens(db, config);
    return { profiles: profiles.map((p) => p.id), groups, panels, targets };
  });
  const tokenInput = settings.pick({ profile: true }).extend({
    token: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/),
    revision: z.string().uuid().nullable(),
  }).strict();
  app.post("/api/admin/xui/token", write, async req => {
    const parsed = tokenInput.safeParse(req.body);
    if (!parsed.success) throw invalid();
    const { profile, token, revision } = parsed.data;
    const target = config.xuiTargets?.find(p => p.id === profile);
    if (!target) throw invalid();
    const current = (await refreshTokens(db, config)).find(t => t.id === profile);
    if (!current || current.unavailable || current.revision !== revision) throw conflict();
    await probe({ ...target, token });
    return saveToken(db, config, target, token, revision, req.user!.id);
  });
  const assignmentPath = "/api/admin/xui/assignments/:userId";
  const positiveId = z.number().int().positive().max(2147483647);
  function targetId(params: unknown) {
    const parsed = z.object({ userId: z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(positiveId) }).safeParse(params);
    if (!parsed.success) throw invalid();
    return parsed.data.userId;
  }
  app.get(assignmentPath, { preHandler }, async (req) => {
    const userId = targetId(req.params);
    return db.$transaction(async tx => {
      if (!await tx.user.findUnique({ where: { id: userId }, select: { id: true } }))
        throw new ApiError("USER_NOT_FOUND", "User not found", 404);
      return { panels: await assignmentOptions(tx, config, userId) };
    });
  });
  app.post(assignmentPath, write, async (req) => {
    const userId = targetId(req.params);
    const parsed = z.object({ backendId: positiveId, revision: z.string().uuid() }).strict().safeParse(req.body);
    if (!parsed.success) throw invalid();
    const created = await db.$transaction(tx =>
      requestAssignment(tx, config, userId, req.user!.id, parsed.data),
    );
    if (!created) throw conflict();
    // No client is issued here: a device reservation enqueues the provision.
    return { userId, backendId: parsed.data.backendId, jobsEnqueued: 0 };
  });
  app.post("/api/admin/xui/probe", write, async (req) => {
    const parsed = settings
      .pick({ profile: true })
      .strict()
      .safeParse(req.body);
    if (!parsed.success) throw invalid();
    await refreshTokens(db, config);
    const p = profiles.find((row) => row.id === parsed.data.profile);
    if (!p) throw invalid();
    return probe(p);
  });
  // A display-only change must never re-enable a panel or contact its upstream.
  const rename = z.object({ id: positiveId, revision: z.string().uuid(), name: input.shape.name }).strict();
  app.post("/api/admin/xui/rename", write, async (req) => {
    const parsed = rename.safeParse(req.body);
    if (!parsed.success || !profiles.length) throw invalid();
    const { id, revision, name } = parsed.data;
    return db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Backend" WHERE id=${id} AND kind='3xui' FOR UPDATE`;
      const row = await tx.backend.findUnique({ where: { id } });
      const current = managed.safeParse(row?.capabilitiesJson).data;
      if (row?.kind !== "3xui" || !current || (current.editorRevision ?? current.revision) !== revision) throw conflict();
      const next = randomUUID();
      await tx.backend.update({ where: { id }, data: { name, capabilitiesJson: { ...current, editorRevision: next } } });
      await recordAudit(tx, { actorType: "admin", actorId: String(req.user!.id), action: "xui.rename",
        backendId: id, success: true, metadata: { revision: next } });
      return { id, revision: next };
    }).catch(e => {
      if (e?.code === "P2002") throw conflict();
      throw e;
    });
  });
  app.post("/api/admin/xui", write, async (req) => {
    const parsed = input.safeParse(req.body);
    if (!parsed.success) throw invalid();
    const { id, revision, name, enabled, ...policy } = parsed.data;
    if (!!id !== !!revision) throw invalid();
    if (enabled) await refreshTokens(db, config);
    const p = profiles.find((row) => row.id === policy.profile);
    if (
      enabled &&
      (!p ||
        !groups.some(
          (g) => g.group === policy.group && g.provider === policy.provider,
        ) ||
        !(await probe(p)).inbounds.some((r) => r.id === policy.inboundId))
    )
      throw invalid();
    return db
      .$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Backend" WHERE kind='3xui' ORDER BY id FOR UPDATE`;
        const old = id ? await tx.backend.findUnique({ where: { id } }) : null;
        const prior = managed.safeParse(old?.capabilitiesJson).data;
        if (id && (!old || old.kind !== "3xui" || (prior?.editorRevision ?? prior?.revision) !== revision))
          throw conflict();
        if (
          !enabled &&
          (!prior ||
            !old ||
            name !== old.name ||
            Object.entries(policy).some(
              ([k, v]) => prior[k as keyof typeof policy] !== v,
            ))
        )
          throw invalid();
        if (
          enabled &&
          old &&
          prior &&
          (old.baseUrl !== p?.base ||
            prior.guid !== p?.guid ||
            prior.profile !== policy.profile ||
            prior.inboundId !== policy.inboundId ||
            prior.group !== policy.group ||
            prior.provider !== policy.provider) &&
          (await tx.backendUser.count({ where: { backendId: id } }))
        )
          throw conflict();
        const ref = `xui:${policy.profile}`;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ref}))`;
        if (
          await tx.backend.count({
            where: {
              kind: "3xui",
              credentialsRef: ref,
              ...(id ? { id: { not: id } } : {}),
            },
          })
        )
          throw conflict();
        const capabilitiesJson = {
          ...policy,
          guid: enabled ? p!.guid : prior!.guid,
          revision: randomUUID(),
        };
        const data = {
          name,
          enabled,
          credentialsRef: ref,
          baseUrl: enabled ? p!.base : old!.baseUrl,
          capabilitiesJson,
        };
        const row = id
          ? await tx.backend.update({ where: { id }, data })
          : await tx.backend.create({ data: { ...data, kind: "3xui" } });
        await recordAudit(tx, {
          actorType: "admin",
          actorId: String(req.user!.id),
          action: id ? "xui.update" : "xui.create",
          backendId: row.id,
          success: true,
          metadata: { enabled, revision: capabilitiesJson.revision },
        });
        return { id: row.id, revision: capabilitiesJson.revision };
      })
      .catch((e) => {
        if (e?.code === "P2002") throw conflict();
        throw e;
      });
  });
}
