import { currentRemovals } from "../services/retry-removal.js";
import { resyncCandidate, retryJob } from "../services/job-retry.js";
import { MAX_ATTEMPTS } from "../workers/lease.js";
import { securityRoutes } from "./security.js";
import { assignmentRoutes } from "./panel-assignments.js";
import { setupRoutes } from "./setup.js";
import { idpRoutes } from "./idp.js";
import { brandingRoutes } from "./branding.js";
import type { PanelModules } from "../providers/panels/modules.js";
import { LOCAL_ISSUER } from "../config.js";
import { directoryFields, directoryVeto } from "../services/directory-status.js";
import { isWebEligible } from "../services/session.js";
import { policyRevisions } from "../services/policy.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { JobStatus, UserStatus, type Prisma } from "@prisma/client";
import type { AppDeps } from "../app.js";
import { ApiError } from "../errors.js";
import {
  makeSessionGuard,
  makeRoleGuard,
  makeCsrfGuard,
} from "../plugins/session-guard.js";
import { enqueueSuspensions } from "../services/outbox.js";
import { recordAudit } from "../services/audit.js";

const uuidSchema = z.string().uuid();

/**
 * Canonical lower-case UUID from the Idempotency-Key header.
 * Anything else (missing, malformed, upper-case) is a 400.
 */
function parseRequestId(header: string | undefined): string {
  const raw = header ?? "";
  const parsed = uuidSchema.safeParse(raw);
  if (!parsed.success || raw !== raw.toLowerCase()) {
    throw new ApiError(
      "INVALID_REQUEST",
      "Idempotency-Key header must be a canonical lower-case UUID",
      400,
    );
  }
  return parsed.data;
}

function clampInt(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const n = Number.parseInt(value ?? "", 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

function parseId(raw: string): number {
  const n = Number.parseInt(raw, 10);
  if (!Number.isInteger(n) || n <= 0 || String(n) !== raw.trim()) {
    throw new ApiError("INVALID_REQUEST", "Invalid id parameter", 400);
  }
  return n;
}

/**
 * Operator/Admin API (§17). Role-guarded; mutations additionally
 * CSRF-guarded. Job rows are created here; the worker that executes
 * them lands in Phase 2 — until then operations stay honestly pending.
 */
export async function adminRoutes(
  app: FastifyInstance,
  deps: AppDeps,
  modules: PanelModules,
) {
  const { config, db } = deps;
  const revisions = policyRevisions(config);
  const sessionGuard = makeSessionGuard(db, config.cookieName, revisions);
  brandingRoutes(app, deps, sessionGuard);
  securityRoutes(app, deps, sessionGuard);
  assignmentRoutes(app, deps, sessionGuard, modules);
  setupRoutes(app, deps, sessionGuard);
  idpRoutes(app, deps, sessionGuard);
  const roleGuard = makeRoleGuard(["OPERATOR", "ADMIN"]);
  const csrfGuard = makeCsrfGuard();
  const readOpts = { preHandler: [sessionGuard, roleGuard] };
  const writeOpts = { preHandler: [sessionGuard, roleGuard, csrfGuard] };

  // Queue age is a local signal, not proof that a worker or panel is down.
  const issueJobs: Prisma.SyncJobWhereInput = {status:{in:["FAILED","UNSUPPORTED"]}};
  const overdueJobs = (now=Date.now()): Prisma.SyncJobWhereInput => ({OR:[
    {status:"PENDING",availableAt:{lt:new Date(now - 300_000)}},
    {status:"RUNNING",OR:[{startedAt:null},{startedAt:{lt:new Date(now - 60_000)}}]},
  ]});

  // ---------- read ----------

  app.get("/api/admin/panels", readOpts, async () => {
    const [panels, counts] = await db.$transaction([
      db.backend.findMany({ where: { retiredAt: null }, orderBy: { id: "asc" }, include: {
        _count: { select: { backendUsers: true, devices: { where: { desiredStatus: "removed_unverified" } }, jobs: { where: { status: { in: ["PENDING", "RUNNING"] } } } } },
      } }),
      db.syncJob.groupBy({ by: ["backendId"], orderBy: { backendId: "asc" }, where: { status: { in: ["FAILED", "UNSUPPORTED"] } }, _count: true }),
    ]);
    const issues = new Map(counts.map(row => [row.backendId, row._count]));
    return { panels: panels.map(({ _count, ...panel }) => ({
      id: panel.id, name: panel.name, kind: panel.kind, enabled: panel.enabled,
      capabilities: modules.capabilities(panel), assignments: _count.backendUsers, queued: _count.jobs, issues: issues.get(panel.id) ?? 0, unverified: _count.devices,
    })) };
  });

  // One explicit observation, never a repair or proof of session termination.
  app.post("/api/admin/panels/observe-device", {
    preHandler: [sessionGuard, makeRoleGuard(["ADMIN"]), csrfGuard],
    config: { rateLimit: { max: config.rateLimitStrictMax } },
  }, async req => {
    const id = z.number().int().positive().max(2147483647);
    const parsed = z.object({ deviceId:id, backendId:id }).strict().safeParse(req.body);
    if (!parsed.success) throw new ApiError("INVALID_REQUEST", "Invalid device", 400);
    const {deviceId, backendId} = parsed.data;
    const snapshot = () => db.vpnDevice.findUnique({where:{id:deviceId}, select:{
      id:true, backendId:true, backend:true, backendResourceId:true, protocol:true,
      desiredStatus:true, policy:true, updatedAt:true,
    }});
    const row = await snapshot();
    if (!row || row.backendId !== backendId || !row.backendResourceId ||
        !modules.devicePolicy(row.backend)?.ownsIssued(deviceId,row.policy))
      throw new ApiError("CONFLICT", "Device unavailable", 409);
    const observed = await modules.observeDevice(row.backend, {
      id:deviceId, protocol:row.protocol, backendResourceId:row.backendResourceId,
    });
    if (JSON.stringify(await snapshot()) !== JSON.stringify(row))
      throw new ApiError("CONFLICT", "Device changed", 409);
    return {deviceId, backendId, desired:row.desiredStatus, ...observed};
  });

  app.post("/api/admin/panels/monitor", {
    preHandler: [sessionGuard, makeRoleGuard(["ADMIN"]), csrfGuard],
    config: { rateLimit: { max: config.rateLimitStrictMax } },
  }, async req => {
    const parsed = z.object({ id: z.number().int().positive().max(2147483647) }).strict().safeParse(req.body);
    if (!parsed.success) throw new ApiError("INVALID_REQUEST", "Invalid panel id", 400);
    const { id } = parsed.data;
    const panel = await db.backend.findUnique({ where: { id } });
    if (!panel?.enabled) throw new ApiError("CONFLICT", "Panel unavailable", 409);
    const sample = await modules.monitor(panel);
    const sync = await db.backendUser.aggregate({ where: { backendId: id }, _max: { lastSyncedAt: true } });
    return { ...sample, checkedAt: new Date().toISOString(), lastSyncedAt: sync._max.lastSyncedAt };
  });

  app.get("/api/admin/summary", readOpts, async () => {
    const [total,blocked,pending,failed,unsupported,running,overdue] = await db.$transaction([
      db.user.count(), db.user.count({where:{adminBlocked:true}}),
      db.syncJob.count({where:{status:"PENDING"}}), db.syncJob.count({where:{status:"FAILED"}}),
      db.syncJob.count({where:{status:"UNSUPPORTED"}}), db.syncJob.count({where:{status:"RUNNING"}}),
      db.syncJob.count({where:overdueJobs()}),
    ], {isolationLevel:"RepeatableRead"});
    return {total,blocked,pending,failed,running,overdue,issues:failed+unsupported};
  });

  app.get("/api/admin/users", readOpts, async (req) => {
    const args = z.object({
      q:z.string().trim().max(120).optional(), status:z.nativeEnum(UserStatus).optional(),
      sort:z.enum(["createdAt","displayName","status","lastSeenAt"]).default("createdAt"),
      dir:z.enum(["asc","desc"]).default("desc"), limit:z.string().optional(), offset:z.string().optional(),
    }).safeParse(req.query);
    if(!args.success) throw new ApiError("INVALID_REQUEST","Invalid user filter",400);
    const query = args.data;
    const limit = clampInt(query.limit, 50, 1, 200);
    const offset = clampInt(query.offset, 0, 0, 1_000_000);
    const where: Prisma.UserWhereInput = {};
    if(query.status) where.status=query.status;
    if(query.q){
      const match = {contains:query.q.replace(/[\\%_]/g,"\\$&"),mode:"insensitive" as const};
      where.OR=[{displayName:match},{email:match},{groups:{some:{group:{name:match}}}}];
    }
    const [total,users] = await db.$transaction([db.user.count({where}),db.user.findMany({
      where,orderBy: [{ [query.sort]:query.dir },{id:query.dir}],
      take: limit,
      skip: offset,
      include: { groups: { include: { group: true } } },
    })], {isolationLevel:"RepeatableRead"});
    return {
      total,
      users: users.map((u) => ({
        id: u.id,
        displayName: u.displayName,
        email: u.email,
        role: u.role,
        status: u.status,
        adminBlocked: u.adminBlocked,
        enabledByPolicy: u.enabledByPolicy,
        disabledReason: u.disabledReason,
        lastSeenAt: u.lastSeenAt,
        updatedAt: u.updatedAt,
        groups: u.groups.map((g) => g.group.name),
      })),
    };
  });

  const identityCheck = { identities: { select: { ...directoryFields, issuer: true, subject: true } } } as const;
  type Target = Prisma.UserGetPayload<{ include: typeof identityCheck }>;
  function canChangeAdmin(actor: number, user: Target) {
    if (actor === user.id || user.issuer === LOCAL_ISSUER) return false;
    if (user.adminBaseRole !== null) return true; // Revocation must work even after a block.
    return user.role !== "ADMIN" && isWebEligible(user) && revisions.get(user.issuer) === user.policyRevision &&
      !directoryVeto(user.identities) && user.identities.some(i => !i.detachedAt && i.issuer === user.issuer && i.subject === user.subject);
  }

  app.post("/api/admin/users/:id/admin-rights", {
    preHandler: [sessionGuard, makeRoleGuard(["ADMIN"]), csrfGuard],
    config: { rateLimit: { max: config.rateLimitStrictMax } },
  }, async req => {
    const id = parseId((req.params as {id:string}).id);
    const actor = req.user!.id;
    const body = z.object({ grant: z.boolean(), expectedUpdatedAt: z.string().datetime() }).strict().safeParse(req.body);
    if (!body.success || id > 2147483647) throw new ApiError("INVALID_REQUEST", "Invalid role change", 400);
    const { grant, expectedUpdatedAt } = body.data;
    return db.$transaction(async tx => {
      // Order both locks identically even for simultaneous reciprocal revocations.
      await tx.$queryRaw`SELECT id FROM "User" WHERE id IN (${actor}, ${id}) ORDER BY id FOR UPDATE`;
      const session = await tx.session.findUnique({where:{id:req.sessionId!}, include:{user:{include:identityCheck}}});
      if (!session || session.userId !== actor || session.expiresAt <= new Date() || session.user.role !== "ADMIN" ||
          !isWebEligible(session.user) || directoryVeto(session.user.identities) || revisions.get(session.user.issuer) !== session.user.policyRevision)
        throw new ApiError("FORBIDDEN", "Administrator session changed", 403);
      const user = await tx.user.findUnique({ where:{id}, include:identityCheck });
      if (!user) throw new ApiError("USER_NOT_FOUND", "User not found", 404);
      if (!canChangeAdmin(actor, user)) throw new ApiError("FORBIDDEN", "Protected or ineligible account", 403);
      if (user.updatedAt.toISOString() !== expectedUpdatedAt || grant === (user.adminBaseRole !== null))
        throw new ApiError("CONFLICT", "Refresh user before changing role", 409);
      const role = grant ? "ADMIN" : user.adminBaseRole!;
      await tx.user.update({where:{id}, data:{role, adminBaseRole:grant ? user.role : null,
        updatedAt:new Date(Math.max(Date.now(), user.updatedAt.getTime()+1))}});
      await tx.session.deleteMany({where:{userId:id}});
      await recordAudit(tx, {actorType:"admin", actorId:String(actor), targetType:"user", targetId:String(id),
        action:grant ? "admin.user.grant" : "admin.user.revoke", success:true, metadata:{from:user.role,to:role}});
      return {userId:id,role,manualAdmin:grant};
    });
  });

  app.get("/api/admin/users/:id", readOpts, async (req) => {
    const id = parseId((req.params as Record<string, string>).id ?? "");
    const user = await db.user.findUnique({
      where: { id },
      include: {
        ...identityCheck,
        groups: { include: { group: true } },
        backendUsers: true,
        devices: true,
        jobs: { orderBy: { createdAt: "desc" }, take: 20 },
      },
    });
    if (user === null) {
      throw new ApiError("USER_NOT_FOUND", "User not found", 404);
    }
    return {
      id: user.id,
      issuer: user.issuer,
      subject: user.subject,
      displayName: user.displayName,
      email: user.email,
      role: user.role,
      manualAdmin: user.adminBaseRole !== null,
      baseRole: user.adminBaseRole ?? user.role,
      canChangeAdmin: req.user!.role === "ADMIN" && canChangeAdmin(req.user!.id, user),
      updatedAt: user.updatedAt,
      status: user.status,
      adminBlocked: user.adminBlocked,
      enabledByPolicy: user.enabledByPolicy,
      disabledReason: user.disabledReason,
      lastSeenAt: user.lastSeenAt,
      groups: user.groups.map((g) => g.group.name),
      backendUsers: user.backendUsers.map((b) => ({
        backendId: b.backendId,
        externalResourceId: b.externalResourceId,
        desiredStatus: b.desiredStatus,
        confirmedStatus: b.confirmedStatus,
        lastSyncedAt: b.lastSyncedAt,
        lastError: b.lastError,
      })),
      devices: user.devices.map((d) => ({
        id: d.id,
        issued: !!d.backendResourceId,
        backendId: d.backendId,
        protocol: d.protocol,
        policy: d.policy,
        title: d.title,
        desiredStatus: d.desiredStatus,
        confirmedStatus: d.confirmedStatus,
      })),
      recentJobs: user.jobs.map((j) => ({
        id: j.id,
        action: j.action,
        status: j.status,
        attempts: j.attempts,
        lastError: j.lastError,
        createdAt: j.createdAt,
      })),
    };
  });

  app.get("/api/admin/jobs", readOpts, async (req) => {
    const id = z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(z.number().max(2147483647));
    const parsed = z.object({
      limit:z.string().optional(), status:z.nativeEnum(JobStatus).optional(),
      view:z.enum(["issues","overdue"]).optional(), before:id.optional(),
      backendId:id.optional(), userId:id.optional(),
    }).strict().safeParse(req.query);
    if (!parsed.success || (parsed.data.view && parsed.data.status))
      throw new ApiError("INVALID_REQUEST", "Invalid job filter", 400);
    const {status,view,before,backendId,userId} = parsed.data;
    const limit = clampInt(parsed.data.limit, 50, 1, 200);
    const page = await db.syncJob.findMany({
      include: { backend: true },
      where: { backendId, userId, id:before ? {lt:before} : undefined,
        ...(view === "overdue" ? overdueJobs() : view === "issues" ? issueJobs : {status}) },
      orderBy: { id: "desc" }, take: limit + 1,
    });
    const jobs = page.slice(0,limit);
    const removals = await currentRemovals(db, jobs, panel => modules.devicePolicy(panel));
    const candidates = req.user?.role === "ADMIN" ? jobs.filter(job => resyncCandidate(modules, job)) : [];
    const latest = candidates.length ? await db.syncJob.groupBy({
      by: ["userId", "backendId"], _max: { id: true },
      where: { action: "resync", OR: candidates.map(({ userId, backendId }) => ({ userId, backendId })) },
    }) : [];
    const latestIds = new Set(latest.map(row => row._max.id));
    const resyncIds = new Set(candidates.filter(job => latestIds.has(job.id)).map(job => job.id));
    return {
      nextBefore: page.length > limit ? jobs[limit-1]!.id : null,
      jobs: jobs.map((j) => ({
        recoveryCheckAt: removals.get(j.id) ?? null,
        maxAttempts: Math.max(MAX_ATTEMPTS, j.attempts + (j.status === "PENDING" ? 1 : 0)),
        retryCandidate: req.user?.role === "ADMIN" && (removals.has(j.id) || resyncIds.has(j.id)),
        id: j.id,
        userId: j.userId,
        backendId: j.backendId,
        action: j.action,
        status: j.status,
        attempts: j.attempts,
        lastError: j.lastError,
        availableAt: j.availableAt,
        createdAt: j.createdAt,
        completedAt: j.completedAt,
      })),
    };
  });

  app.post("/api/admin/jobs/retry-failed", {
    preHandler: [sessionGuard, makeRoleGuard(["ADMIN"]), csrfGuard],
    config: { rateLimit: { max: config.rateLimitStrictMax } },
  }, async req => {
    const number = z.number().int().positive().max(2147483647);
    const batch = z.object({jobs:z.array(z.object({id:number,attempts:number}).strict()).min(1).max(200)}).strict().safeParse(req.body);
    if (!batch.success || new Set(batch.data.jobs.map(j=>j.id)).size !== batch.data.jobs.length)
      throw new ApiError("INVALID_REQUEST","Invalid retry selection",400);
    let queued = 0;
    const skippedIds: number[] = [], failedIds: number[] = [];
    // Independent transactions: one job must not roll back or hide its siblings.
    for (const {id,attempts} of batch.data.jobs) {
      try {
        await db.$transaction(tx=>retryJob(tx,config,modules,id,req.user!.id,attempts));
        queued++;
      } catch (e) {
        if (e instanceof ApiError && [404,409].includes(e.httpStatus)) skippedIds.push(id);
        else {
          // The class only: database messages may carry values.
          req.log.error({jobId:id, errorName:e instanceof Error ? e.name : "unknown"}, "job retry failed");
          failedIds.push(id);
        }
      }
    }
    return {queued,skipped:skippedIds.length,failed:failedIds.length,skippedIds,failedIds};
  });

  app.post("/api/admin/jobs/:id/retry", {
    preHandler: [sessionGuard, makeRoleGuard(["ADMIN"]), csrfGuard],
    config: { rateLimit: { max: config.rateLimitStrictMax } },
  }, async req => {
    const id = parseId((req.params as Record<string, string>).id ?? "");
    // Older clients submit no body. A supplied attempt must match the reviewed job.
    const selection = z.object({attempts:z.number().int().positive().max(2147483647)}).strict().optional().safeParse(req.body);
    if (!selection.success) throw new ApiError("INVALID_REQUEST", "Invalid retry selection", 400);
    return db.$transaction(tx => retryJob(tx, config, modules, id, req.user!.id, selection.data?.attempts));
  });

  app.get("/api/admin/audit", readOpts, async (req) => {
    const query = req.query as Record<string, string | undefined>;
    const limit = clampInt(query.limit, 50, 1, 200);
    const events = await db.auditEvent.findMany({
      orderBy: { createdAt: "desc" },
      take: limit,
    });
    const isPerson = (type: string | null) => type === "user" || type === "admin" || type === "operator";
    const userIds = [...new Set(events.flatMap((event) =>
      [isPerson(event.actorType) ? event.actorId : null,
       event.targetType === "user" ? event.targetId : null]
        .map(value => Number(value))
        .filter(value => Number.isSafeInteger(value) && value > 0)))];
    const users = await db.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, displayName: true, email: true, role: true },
    });
    const identities = new Map(users.map(user => [String(user.id), user]));
    const identity = (type: string | null, id: string | null) =>
      isPerson(type) && id ? identities.get(id) ?? null : null;
    return {
      events: events.map((e) => ({
        id: e.id,
        actorType: e.actorType,
        actorId: e.actorId,
        action: e.action,
        targetType: e.targetType,
        targetId: e.targetId,
        backendId: e.backendId,
        actor: identity(e.actorType, e.actorId),
        target: identity(e.targetType, e.targetId),
        success: e.success,
        metadata: e.metadataJson,
        createdAt: e.createdAt,
      })),
    };
  });

  // ---------- mutations ----------

  // Legacy detail actions have no body. A bulk decision must match the reviewed snapshot.
  async function lockHoldTarget(tx: Prisma.TransactionClient, id: number, actor: { id: number; role: string }, body: unknown, block: boolean) {
    const parsed = z.object({ expectedUpdatedAt: z.string().datetime() }).strict().optional().safeParse(body);
    if (!parsed.success) throw new ApiError("INVALID_REQUEST", "Invalid user revision", 400);
    const [user] = await tx.$queryRaw<Array<{ role: string; adminBlocked: boolean; status: string; updatedAt: Date }>>`
      SELECT role, "adminBlocked", status, "updatedAt" FROM "User" WHERE id = ${id} FOR UPDATE`;
    if (!user) throw new ApiError("USER_NOT_FOUND", "User not found", 404);
    if (actor.id === id || (user.role !== "USER" && (parsed.data || actor.role !== "ADMIN")))
      throw new ApiError("FORBIDDEN", "Protected account", 403);
    if (parsed.data && (user.updatedAt.toISOString() !== parsed.data.expectedUpdatedAt || user.adminBlocked === block))
      throw new ApiError("CONFLICT", "Refresh user before changing hold", 409);
    return user;
  }

  app.post(
    "/api/admin/users/:id/block",
    writeOpts,
    async (req) => {
      const id = parseId((req.params as Record<string, string>).id ?? "");
      return db.$transaction(async (tx) => {
        await lockHoldTarget(tx, id, req.user!, req.body, true);
        const changed = await tx.user.updateMany({
          where: { id },
          data: {
            adminBlocked: true,
            status: "BLOCKED",
            enabledByPolicy: false,
            disabledReason: "admin.block",
          },
        });
        if (!changed.count) throw new ApiError("USER_NOT_FOUND", "User not found", 404);
        await tx.session.deleteMany({ where: { userId: id } });
        const summary = await enqueueSuspensions(tx, id);
        await recordAudit(tx, {
          actorType: req.user?.role === "ADMIN" ? "admin" : "operator",
          actorId: String(req.user?.id ?? "unknown"),
          action: "admin.user.block",
          targetType: "user",
          targetId: String(id),
          success: true,
          metadata: summary,
        });
        return {
          userId: id,
          status: "BLOCKED",
          jobsEnqueued: summary.jobsEnqueued,
          note: summary.assignments === 0
            ? "No backend assignments recorded"
            : "Local block only; this response does not confirm VPN termination",
        };
      });
    },
  );

  app.post(
    "/api/admin/users/:id/unblock",
    writeOpts,
    async (req) => {
      const id = parseId((req.params as Record<string, string>).id ?? "");
      // Removing an admin hold is not a new identity assertion.
      return db.$transaction(async (tx) => {
        const user = await lockHoldTarget(tx, id, req.user!, req.body, false);
        if (!user.adminBlocked) return { userId: id, status: user.status, jobsEnqueued: 0 };

        await tx.user.update({
          where: { id },
          data: {
            adminBlocked: false,
            enabledByPolicy: false,
            status: "DISABLED",
            disabledReason: "REAUTH_REQUIRED",
          },
        });
        await tx.session.deleteMany({ where: { userId: id } });
        await recordAudit(tx, {
          actorType: req.user?.role === "ADMIN" ? "admin" : "operator",
          actorId: String(req.user?.id ?? "unknown"),
          action: "admin.user.unblock",
          targetType: "user",
          targetId: String(id),
          success: true,
          metadata: { statusFrom: user.status, statusTo: "DISABLED", reason: "REAUTH_REQUIRED", jobsEnqueued: 0 },
        });
        return { userId: id, status: "DISABLED", jobsEnqueued: 0 };
      });
    },
  );

  app.post(
    "/api/admin/users/:id/resync",
    writeOpts,
    async (req) => {
      const id = parseId((req.params as Record<string, string>).id ?? "");
      const requestId = parseRequestId(
        req.headers["idempotency-key"] as string | undefined,
      );

      return db.$transaction(async (tx) => {
        // Lock the target user so concurrent resyncs with the same
        // requestId serialize on the receipt insert.
        const [locked] = await tx.$queryRaw<Array<{ id: number }>>`
          SELECT id FROM "User" WHERE id = ${id} FOR UPDATE`;
        if (!locked) {
          throw new ApiError("USER_NOT_FOUND", "User not found", 404);
        }

        // Receipt first: a replay of the same requestId enqueues nothing
        // and writes no extra audit.
        const receipts = await tx.resyncReceipt.createMany({
          data: [{ userId: id, requestId }],
          skipDuplicates: true,
        });
        if (receipts.count === 0) {
          return { userId: id, jobsEnqueued: 0, replayed: true };
        }

        // Only backends this user is assigned to AND that are enabled.
        const assignments = await tx.backendUser.findMany({
          where: { userId: id, backend: { enabled: true } },
        });

        const jobsEnqueued = assignments.length;
        if (jobsEnqueued > 0) {
          await tx.syncJob.createMany({
            data: assignments.map((row) => ({
              userId: id,
              backendId: row.backendId,
              action: "resync",
              idempotencyKey: `resync:${id}:${row.backendId}:${requestId}`,
              payloadJson: { version: row.version, assignmentId: row.id },
            })),
          });
        }

        await recordAudit(tx, {
          actorType: req.user?.role === "ADMIN" ? "admin" : "operator",
          actorId: String(req.user?.id ?? "unknown"),
          action: "admin.user.resync",
          targetType: "user",
          targetId: String(id),
          success: true,
          metadata: { requestId, jobsEnqueued },
        });

        return {
          userId: id,
          jobsEnqueued,
          note:
            jobsEnqueued === 0
              ? "No enabled backend assignments; retry with a new key after assignment"
              : undefined,
        };
      });
    },
  );

  app.post(
    "/api/admin/reconcile",
    writeOpts,
    async (_req) => {
      // Full reconciliation worker + IdP snapshot comparison land in
      // Phase 4. Refusing honestly instead of faking a success.
      throw new ApiError(
        "NOT_IMPLEMENTED",
        "Full reconciliation worker lands in Phase 4",
        501,
      );
    },
  );
  return sessionGuard;
}
