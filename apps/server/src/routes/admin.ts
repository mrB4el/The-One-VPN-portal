import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../app.js";
import { ApiError } from "../errors.js";
import {
  makeSessionGuard,
  makeRoleGuard,
  makeCsrfGuard,
} from "../plugins/session-guard.js";
import { evaluateAccess } from "../services/policy.js";
import { recordAudit } from "../services/audit.js";
import { parseCsvList, parseRoleMap } from "../config.js";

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
): Promise<void> {
  const { config, db } = deps;
  const sessionGuard = makeSessionGuard(db, config.cookieName);
  const roleGuard = makeRoleGuard(["OPERATOR", "ADMIN"]);
  const csrfGuard = makeCsrfGuard();
  const readOpts = { preHandler: [sessionGuard, roleGuard] };
  const writeOpts = { preHandler: [sessionGuard, roleGuard, csrfGuard] };

  // ---------- read ----------

  app.get("/api/admin/users", readOpts, async (req) => {
    const query = req.query as Record<string, string | undefined>;
    const limit = clampInt(query.limit, 50, 1, 200);
    const offset = clampInt(query.offset, 0, 0, 1_000_000);
    const total = await db.user.count();
    const users = await db.user.findMany({
      orderBy: { createdAt: "desc" },
      take: limit,
      skip: offset,
      include: { groups: { include: { group: true } } },
    });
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
        groups: u.groups.map((g) => g.group.name),
      })),
    };
  });

  app.get("/api/admin/users/:id", readOpts, async (req) => {
    const id = parseId((req.params as Record<string, string>).id ?? "");
    const user = await db.user.findUnique({
      where: { id },
      include: {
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
    const query = req.query as Record<string, string | undefined>;
    const limit = clampInt(query.limit, 50, 1, 200);
    const status = query.status;
    const where = status ? { status: status as never } : {};
    const jobs = await db.syncJob.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
    });
    return {
      jobs: jobs.map((j) => ({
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

  app.get("/api/admin/audit", readOpts, async (req) => {
    const query = req.query as Record<string, string | undefined>;
    const limit = clampInt(query.limit, 50, 1, 200);
    const events = await db.auditEvent.findMany({
      orderBy: { createdAt: "desc" },
      take: limit,
    });
    return {
      events: events.map((e) => ({
        id: e.id,
        actorType: e.actorType,
        actorId: e.actorId,
        action: e.action,
        targetType: e.targetType,
        targetId: e.targetId,
        backendId: e.backendId,
        success: e.success,
        metadata: e.metadataJson,
        createdAt: e.createdAt,
      })),
    };
  });

  // ---------- mutations ----------

  app.post(
    "/api/admin/users/:id/block",
    writeOpts,
    async (req) => {
      const id = parseId((req.params as Record<string, string>).id ?? "");
      const user = await db.user.findUnique({ where: { id } });
      if (user === null) {
        throw new ApiError("USER_NOT_FOUND", "User not found", 404);
      }

      // Local block is recorded immediately (§13.1); backend revoke jobs
      // are enqueued and executed by the worker (Phase 2).
      await db.user.update({
        where: { id },
        data: {
          adminBlocked: true,
          status: "BLOCKED",
          enabledByPolicy: false,
          disabledReason: "admin.block",
        },
      });

      const backends = await db.backend.findMany({ where: { enabled: true } });
      let jobsEnqueued = 0;
      for (const backend of backends) {
        // Deterministic idempotency key: repeated block clicks never
        // duplicate a pending revoke job.
        const key = `admin-block:${id}:${backend.id}`;
        const existing = await db.syncJob.findFirst({
          where: { idempotencyKey: key, status: "PENDING" },
        });
        if (existing === null) {
          await db.syncJob.create({
            data: {
              userId: id,
              backendId: backend.id,
              action: "suspend",
              idempotencyKey: key,
              payloadJson: {},
            },
          });
          jobsEnqueued += 1;
        }
      }

      await recordAudit(db, {
        actorType: req.user?.role === "ADMIN" ? "admin" : "operator",
        actorId: String(req.user?.id ?? "unknown"),
        action: "admin.user.block",
        targetType: "user",
        targetId: String(id),
        success: true,
        metadata: { jobsEnqueued, backendsEnabled: backends.length },
      });

      return {
        userId: id,
        status: "BLOCKED",
        jobsEnqueued,
        note:
          backends.length === 0
            ? "No backends configured yet — nothing to revoke on the backend side"
            : undefined,
      };
    },
  );

  app.post(
    "/api/admin/users/:id/unblock",
    writeOpts,
    async (req) => {
      const id = parseId((req.params as Record<string, string>).id ?? "");
      const user = await db.user.findUnique({
        where: { id },
        include: { groups: { include: { group: true } } },
      });
      if (user === null) {
        throw new ApiError("USER_NOT_FOUND", "User not found", 404);
      }

      const groups = user.groups.map((g) => g.group.name);
      const decision = evaluateAccess({
        claims: { groups, active: true },
        adminBlocked: false,
        allowedGroups: parseCsvList(config.vpnAllowedGroups),
      });

      const nextStatus = decision.allowed ? "PROVISIONING" : "DISABLED";
      await db.user.update({
        where: { id },
        data: {
          adminBlocked: false,
          status: nextStatus,
          enabledByPolicy: decision.allowed,
          disabledReason: decision.reason,
        },
      });

      // Resume jobs for backends that currently hold a suspended state.
      const suspended = await db.backendUser.findMany({
        where: { userId: id, desiredStatus: "disabled" },
        include: { backend: true },
      });
      let jobsEnqueued = 0;
      for (const row of suspended) {
        if (!row.backend.enabled) continue;
        const key = `admin-unblock:${id}:${row.backendId}`;
        const existing = await db.syncJob.findFirst({
          where: { idempotencyKey: key, status: "PENDING" },
        });
        if (existing === null) {
          await db.syncJob.create({
            data: {
              userId: id,
              backendId: row.backendId,
              action: "resume",
              idempotencyKey: key,
              payloadJson: {},
            },
          });
          jobsEnqueued += 1;
        }
      }

      await recordAudit(db, {
        actorType: req.user?.role === "ADMIN" ? "admin" : "operator",
        actorId: String(req.user?.id ?? "unknown"),
        action: "admin.user.unblock",
        targetType: "user",
        targetId: String(id),
        success: true,
        metadata: {
          statusFrom: user.status,
          statusTo: nextStatus,
          jobsEnqueued,
          matchedGroup: decision.matchedGroup,
        },
      });

      return { userId: id, status: nextStatus, jobsEnqueued };
    },
  );

  app.post(
    "/api/admin/users/:id/resync",
    writeOpts,
    async (req) => {
      const id = parseId((req.params as Record<string, string>).id ?? "");
      const user = await db.user.findUnique({ where: { id } });
      if (user === null) {
        throw new ApiError("USER_NOT_FOUND", "User not found", 404);
      }

      const backends = await db.backend.findMany({ where: { enabled: true } });
      let jobsEnqueued = 0;
      for (const backend of backends) {
        await db.syncJob.create({
          data: {
            userId: id,
            backendId: backend.id,
            action: "resync",
            idempotencyKey: `resync:${id}:${backend.id}:${randomUUID()}`,
            payloadJson: {},
          },
        });
        jobsEnqueued += 1;
      }

      await recordAudit(db, {
        actorType: req.user?.role === "ADMIN" ? "admin" : "operator",
        actorId: String(req.user?.id ?? "unknown"),
        action: "admin.user.resync",
        targetType: "user",
        targetId: String(id),
        success: true,
        metadata: { jobsEnqueued, backendsEnabled: backends.length },
      });

      return {
        userId: id,
        jobsEnqueued,
        note:
          backends.length === 0
            ? "No backends configured yet — jobs will be created once adapters are registered"
            : undefined,
      };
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
}