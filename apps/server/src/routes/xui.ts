import type { FastifyInstance } from "fastify";
import { registration, publicFetch, serviceEdit } from "../providers/panels/3xui/profiles.js";
import { profileBinding } from "../services/xui-policy.js";
import { randomBytes, randomUUID } from "node:crypto";
import { assignmentRoutes } from "./panel-assignments.js";
import { z } from "zod";
import type { AppDeps } from "../app.js";
import { ApiError } from "../errors.js";
import {
  makeCsrfGuard,
  makeRoleGuard,
  type makeSessionGuard,
} from "../plugins/session-guard.js";
import { providers, parseCsvList } from "../config.js";
import { allPanelGroup, assignmentOptions, requestAssignment, managed, policyGroups, settings, type Profile } from "../services/xui-policy.js";
import { XuiClient } from "../providers/panels/xui.js";
import { recordAudit } from "../services/audit.js";
import { refreshTokens, removeProfile, saveToken } from "../services/xui-tokens.js";

import { isRelease, isTested, release as lastTested } from "../providers/panels/lucx/adapter.js";

const input = settings
  .extend({
    name: z.string().trim().min(1).max(80),
    enabled: z.boolean(),
    // Older clients spread catalog rows into edits. Ignore this server-derived hint.
    removalBlocked: z.enum(["enabled","devices","jobs","assignments"]).nullable().optional(),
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
  const groups = [allPanelGroup, ...providers(config)
    .filter((p) => !p.linkOnly)
    .flatMap((p) =>
      parseCsvList(p.vpnAllowedGroups).map((group) => ({
        provider: p.id,
        group,
      })),
    )];
  const preHandler = [guard, makeRoleGuard(["ADMIN"])];
  const write = {
    preHandler: [...preHandler, makeCsrfGuard()],
    config: { rateLimit: { max: config.rateLimitStrictMax } },
  };
  async function probe(p: Profile) {
    const client = new XuiClient(p.base, p.token, xuiFetch ?? (p.portal ? publicFetch : fetch),{autoMember:p.autoMember,memberBase:p.memberBase,memberKey:p.memberKey,memberCheckBase:p.memberCheckBase,memberCheckKey:p.memberCheckKey});
    const { version, rows, awg31, awg30 } = await client.inventory(p.guid);
    if (isRelease(version)) {
      const local=rows.find(r=>r.protocol==="csqtt" && r.nodeId===null && r.enable && r.port>0);
      if((p.autoMember || p.memberCheckBase) && !local) throw invalid();
      if(p.memberBase || p.memberCheckBase || p.autoMember) await client.checkMember(p.guid,local?.id ?? 0,"portal-probe-"+randomUUID());
      const inventory=rows.map(({id,port,protocol,remark,enable,nodeId})=>{
        const kind=protocol==="awg" ? (awg31?.includes(id)?"AWG3.1":awg30?.includes(id)?"AWG3.0":undefined) :
          protocol==="vless" ? "VLESS" : protocol==="csqtt" ? "CSQTT" : undefined;
        const needsBase=(kind==="VLESS" || kind==="AWG3.1" || kind==="AWG3.0") && !p.subBase;
        const reason=!enable ? "disabled" : nodeId!==null ? "remote" : !port || !kind ? "unsupported" :
          needsBase || (kind==="VLESS" && !p.vlessBase) ? "subscription" : undefined;
        const native=kind==="CSQTT" && !reason && !p.memberBase && !p.autoMember;
        return {id,port,protocol:kind ?? protocol,remark,reason,...(native?{native:true as const}:{})};
      });
      const inbounds=inventory.filter(r=>!r.reason).map(({id,port,protocol,native})=>({id,port,protocol,native}));
      return {version,lastTested,tested:isTested(version),total:rows.length,inbounds,inventory};
    }
    if (p.memberBase || p.autoMember) throw invalid();
    const inbounds = rows
      .filter(
        (r) =>
          r.enable && r.protocol === "vless" && r.nodeId === null && r.port > 0,
      )
      .map(({ id, port }) => ({ id, port }));
    const { revocationIsolation, mcpEnabled } = await client.diagnostics();
    return { version, total: rows.length, inbounds, revocationIsolation,
      ...(version === "3.13.0" ? { mcpEnabled } : {}) };
  }
  app.get("/api/admin/xui", { preHandler }, async () => {
    const rows = await db.backend.findMany({
      where: { kind: "3xui", retiredAt: null },
      include: { _count: {select: {backendUsers:true, devices:true, jobs:true}} },
      orderBy: { id: "asc" },
    });
    const panels = rows.flatMap(({ id, name, enabled, capabilitiesJson, _count }) => {
      const m = managed.safeParse(capabilitiesJson);
      if (!m.success) return [];
      const { guid, editorRevision, backfill, ...policy } = m.data;
      const removalBlocked = enabled ? "enabled" : _count.devices ? "devices" : _count.jobs ? "jobs" :
        _count.backendUsers ? "assignments" : null;
      return [{ id, name, enabled, removalBlocked, ...policy, revision: editorRevision ?? policy.revision }];
    });
    const targets = await refreshTokens(db, config);
    return { profiles: profiles.map((p) => p.id), groups, panels, targets:targets.map(target=>{
      const visible: typeof target & {removalRevision?:string} = {...target};
      if (rows.some(row => row.credentialsRef === `xui:${target.id}`)) delete visible.removalRevision;
      return profiles.some(p=>p.id===target.id && p.portal) ? {...visible,editable:true} : visible;
    }),
      ...(config.xuiPortal ? {canRegister:true} : {}) };
  });
  const removal = z.object({profile:settings.shape.profile, revision:z.string().uuid()}).strict();
  app.post("/api/admin/xui/profiles/remove", write, async req => {
    const parsed = removal.safeParse(req.body);
    if (!parsed.success) throw invalid();
    return removeProfile(db,config,parsed.data.profile,parsed.data.revision,req.user!.id);
  });
  app.post("/api/admin/xui/profiles", write, async (req,reply) => {
    const parsed = registration.safeParse(req.body);
    if (!config.xuiPortal || !config.subscriptionKeyHex || !parsed.success) throw invalid();
    const {id, base, subBase, token, memberBase, memberKey, memberCheckBase, memberCheckKey, autoMember} = parsed.data;
    const catalog = await refreshTokens(db,config);
    if (catalog.some(t=>t.id===id) || profiles.some(t=>t.id===id)) throw conflict();
    const guid = await new XuiClient(base, token, xuiFetch ?? publicFetch).discoverGuid();
    const target: Profile = {id, base, subBase, guid, key:randomBytes(32).toString("hex"),
      managedToken:true, portal:true, token, memberBase, memberKey, memberCheckBase, memberCheckKey, autoMember};
    const probed=await probe(target);
    if (!subBase && (!isRelease(probed.version) ||
        !probed.inbounds.some(r=>"protocol" in r && r.protocol==="CSQTT"))) throw invalid();
    const saved = await saveToken(db,config,target,token,null,req.user!.id);
    return reply.code(201).send({id,...saved});
  });
  app.post("/api/admin/xui/services",write,async req=>{
    const parsed=serviceEdit.safeParse(req.body);
    if (!config.xuiPortal || !config.subscriptionKeyHex || !parsed.success) throw invalid();
    const {profile,revision,...changes}=parsed.data;
    const current=(await refreshTokens(db,config)).find(t=>t.id===profile);
    const target=profiles.find(p=>p.portal && p.id===profile);
    if (!target || !current || current.unavailable || current.revision!==revision) throw conflict();
    if (changes.memberKey===target.token || (changes.memberBase && changes.memberBase!==target.memberBase && changes.memberKey===target.memberKey)) throw invalid();
    const next={...target,...changes};
    if(changes.autoMember){delete next.memberBase;delete next.memberKey;delete next.memberCheckBase;delete next.memberCheckKey;}
    if(changes.memberBase) delete next.autoMember;
    if ((next.memberBase && next.memberCheckBase) || (changes.memberCheckKey && (changes.memberCheckKey===target.token || changes.memberCheckKey===target.memberKey))) throw invalid();
    if (!isRelease((await probe(next)).version)) throw invalid();
    return saveToken(db,config,next,target.token,revision,req.user!.id,true);
  });
  const tokenInput = settings.pick({ profile: true }).extend({
    token: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/),
    revision: z.string().uuid().nullable(),
  }).strict();
  app.post("/api/admin/xui/token", write, async req => {
    const parsed = tokenInput.safeParse(req.body);
    if (!parsed.success) throw invalid();
    const { profile, token, revision } = parsed.data;
    const current = (await refreshTokens(db, config)).find(t => t.id === profile);
    const target = config.xuiTargets?.find(p => p.id === profile) ?? profiles.find(p=>p.portal && p.id===profile);
    if (!target) throw invalid();
    if (!current || current.unavailable || current.revision !== revision) throw conflict();
    await probe({ ...target, token });
    return saveToken(db, config, target, token, revision, req.user!.id);
  });
  const positiveId = z.number().int().positive().max(2147483647);
  assignmentRoutes(app, { db, config }, guard, {
    assignmentOptions: (tx, id) => assignmentOptions(tx, config, id),
    requestAssignment: (tx, id, actor, data) => requestAssignment(tx, config, id, actor, data),
  }, "/api/admin/xui/assignments/:userId");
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
  const removePanel = z.object({ id:positiveId, revision:z.string().uuid() }).strict();
  app.post("/api/admin/xui/remove", write, async req => {
    const parsed = removePanel.safeParse(req.body);
    if (!parsed.success) throw invalid();
    const {id, revision} = parsed.data;
    return db.$transaction(async tx => {
      const row = await tx.backend.findUnique({where:{id}});
      const current = managed.safeParse(row?.capabilitiesJson).data;
      if (!current || row?.kind !== "3xui" || row.enabled ||
          (current.editorRevision ?? current.revision) !== revision) throw conflict();
      const [result] = await tx.$queryRaw<{removed:boolean}[]>`
        SELECT public.remove_unused_xui(${id}::integer, ${revision}::uuid) AS removed`;
      if (!result?.removed) throw conflict();
      await recordAudit(tx, {actorType:"admin", actorId:String(req.user!.id), action:"xui.remove",
        targetType:"backend", targetId:String(id), success:true, metadata:{revision,profile:current.profile}});
      return {removed:true};
    });
  });
  // History stays. Keys without revocation evidence are reported, never called revoked.
  const retire = removePanel.extend({acceptUnverified:z.boolean().default(false)});
  app.post("/api/admin/xui/retire", write, async req => {
    const parsed = retire.safeParse(req.body);
    if (!parsed.success) throw invalid();
    const {id, revision, acceptUnverified} = parsed.data;
    return db.$transaction(async tx => {
      const [result] = await tx.$queryRaw<{unverified:number}[]>`
        SELECT public.retire_xui_panel(${id}::integer, ${revision}::uuid, ${acceptUnverified}::boolean) AS unverified`;
      const unverified = result?.unverified ?? -1;
      if (unverified < 0) throw conflict();
      if (unverified > 0 && !acceptUnverified) return {retired:false, unverified};
      await recordAudit(tx, {actorType:"admin", actorId:String(req.user!.id), action:"xui.retire", backendId:id,
        targetType:"backend", targetId:String(id), success:true, metadata:{revision, unverified}});
      return {retired:true, unverified};
    });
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
      if (row?.kind !== "3xui" || row.retiredAt || !current || (current.editorRevision ?? current.revision) !== revision) throw conflict();
      const next = randomUUID();
      await tx.backend.update({ where: { id }, data: { name, capabilitiesJson: { ...current, editorRevision: next } } });
      await recordAudit(tx, { actorType: "admin", actorId: String(req.user!.id), action: "xui.rename",
        backendId: id, targetType: "backend", targetId: String(id), success: true, metadata: { revision: next } });
      return { id, revision: next };
    }).catch(e => {
      if (e?.code === "P2002") throw conflict();
      throw e;
    });
  });
  app.post("/api/admin/xui", write, async (req) => {
    const parsed = input.safeParse(req.body);
    if (!parsed.success) throw invalid();
    const { id, revision, name, enabled, removalBlocked: _ignored, ...policy } = parsed.data;
    if (!!id !== !!revision) throw invalid();
    const snapshot = enabled ? await refreshTokens(db, config) : [];
    const p = profiles.find((row) => row.id === policy.profile);
    const selectedGroups = policyGroups(policy);
    if (new Set(selectedGroups.map(group => `${group.provider}\0${group.group}`)).size !== selectedGroups.length)
      throw invalid();
    if (enabled) {
      if (!p || !selectedGroups.length ||
          selectedGroups.some(selected => !(
            selected.provider === allPanelGroup.provider &&
            selected.group === allPanelGroup.group
          ) && !groups.some(
            (g) => g.group === selected.group && g.provider === selected.provider,
          ))) throw invalid();
      const probed = await probe(p);
      if (!p.subBase && (policy.protocol !== "CSQTT" || !isRelease(probed.version) ||
          !probed.inbounds.some(r => "protocol" in r && r.protocol === "CSQTT"))) throw invalid();
      if (!probed.inbounds.some((r) => r.id === policy.inboundId &&
          ("protocol" in r ? r.protocol : undefined)===policy.protocol &&
          ("native" in r ? r.native : undefined)===policy.native)) throw invalid();
    }
    return db
      .$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Backend" WHERE kind='3xui' ORDER BY id FOR UPDATE`;
        const old = id ? await tx.backend.findUnique({ where: { id } }) : null;
        const prior = managed.safeParse(old?.capabilitiesJson).data;
        if (prior && !prior.native && policy.native) throw invalid();
        if (id && (!old || old.kind !== "3xui" || old.retiredAt || (prior?.editorRevision ?? prior?.revision) !== revision))
          throw conflict();
        if (
          !enabled &&
          (!prior ||
            !old ||
            name !== old.name || prior.protocol !== policy.protocol ||
            JSON.stringify(policyGroups(prior)) !== JSON.stringify(selectedGroups) ||
            Object.entries(policy).some(
              ([k, v]) => k !== "accessGroups" && prior[k as keyof typeof prior] !== v,
            ))
        )
          throw invalid();
        if (
          enabled &&
          old &&
          prior &&
          (old.baseUrl !== profileBinding(p!) ||
            prior.guid !== p?.guid ||
            prior.profile !== policy.profile ||
            prior.inboundId !== policy.inboundId || prior.protocol !== policy.protocol ||
            JSON.stringify(policyGroups(prior)) !== JSON.stringify(selectedGroups)) &&
          (await tx.backendUser.count({ where: { backendId: id } }))
        )
          throw conflict();
        const ref = `xui:${policy.profile}`;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ref}))`;
        if (
          (await tx.backend.findMany({where:{kind:"3xui",credentialsRef:ref,...(id ? {id:{not:id}} : {})},
            select:{capabilitiesJson:true}})).some(other=>{
              const existing=managed.safeParse(other.capabilitiesJson).data;
              return !existing?.protocol || !policy.protocol || existing.protocol===policy.protocol || existing.inboundId===policy.inboundId;
            })
        )
          throw conflict();
        // A profile may have been removed or replaced while its probe was in flight.
        if (enabled && p?.portal) {
          const expected = snapshot.find(t => t.id === policy.profile && !t.unavailable)?.revision;
          const current = await tx.xuiToken.findUnique({where:{id:policy.profile}, select:{revision:true}});
          if (!expected || current?.revision !== expected) throw conflict();
        }
        // Bound this one-time rollout to accounts already present at creation.
        const last = !old && enabled ? await tx.user.findFirst({orderBy:{id:"desc"},select:{id:true}}) : null;
        const backfill = last ? {through:last.id,after:0} : prior?.backfill;
        const capabilitiesJson = {
          ...(backfill ? {backfill} : {}),
          ...policy,
          provider: selectedGroups[0]!.provider,
          group: selectedGroups[0]!.group,
          ...(policy.accessGroups ? { accessGroups: selectedGroups } : {}),
          guid: enabled ? p!.guid : prior!.guid,
          revision: randomUUID(),
        };
        const data = {
          name,
          enabled,
          credentialsRef: ref,
          baseUrl: enabled ? profileBinding(p!) : old!.baseUrl,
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
          targetType: "backend",
          targetId: String(row.id),
          success: true,
          metadata: { enabled, ...(policy.native ? {native:true} : {}), revision: capabilitiesJson.revision },
        });
        return { id: row.id, revision: capabilitiesJson.revision };
      })
      .catch((e) => {
        if (e?.code === "P2002") throw conflict();
        throw e;
      });
  });
}