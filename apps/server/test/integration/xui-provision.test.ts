import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, expect, it } from "vitest";
import pino from "pino";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";
import { policyRevision } from "../../src/services/policy.js";
import { createSession } from "../../src/services/session.js";
import { vlessIdentity } from "../../src/providers/panels/xui-identity.js";
import { runManagedOnce } from "../../src/workers/managed-xui.js";
import { testDatabaseUrl } from "../database.js";

const db = new PrismaClient({ datasourceUrl: testDatabaseUrl(process.env) });
afterAll(async () => { await db.$disconnect(); });

// Routes under test never touch OIDC; the service is only required by buildApp.
const unusedOidc = {
  async beginLogin(): Promise<never> { throw Error("unused"); },
  async completeLogin(): Promise<never> { throw Error("unused"); },
};

async function fixture(slot: string) {
  const guid = randomUUID();
  const revision = randomUUID();
  const nextRevision = randomUUID();
  const profile = {
    id: slot,
    base: `https://${slot}.invalid`,
    guid,
    subBase: "https://sub.invalid/links/",
  };
  const issuer = `https://${slot}.idp.invalid`;
  const config = loadConfig({
    DATABASE_URL: testDatabaseUrl(process.env),
    PUBLIC_URL: "https://portal.invalid",
    OIDC_ISSUER_URL: issuer,
    OIDC_CLIENT_ID: "portal-client",
    OIDC_CLIENT_SECRET: "",
    VPN_ALLOWED_GROUPS: "vpn-users",
    SESSION_TTL_SECONDS: "3600",
    RATE_LIMIT_GLOBAL_MAX: "1000000",
    RATE_LIMIT_STRICT_MAX: "1000000",
    LOG_LEVEL: "silent",
    XUI_PROFILES: JSON.stringify([profile]),
    [`XUI_${slot.toUpperCase()}_TOKEN`]: "sensitive-token",
    [`XUI_${slot.toUpperCase()}_KEY`]: "ab".repeat(32),
    SUBSCRIPTION_KEY_HEX: "ef".repeat(32),
  });
  const key = "ab".repeat(32);
  const clients: { email: string; id: string; subId: string; enable: boolean }[] = [];
  const bulkDel: unknown[] = [];
  const hooks: { onAdd?: () => Promise<void> | void; hideAfterAdd: boolean } = {
    hideAfterAdd: false,
  };
  let hideInspect = false;
  let writes = 0;
  const send: typeof fetch = async (url, init) => {
    const u = String(url);
    if (u.endsWith("server/status"))
      return Response.json({ success: true, obj: { panelGuid: guid, panelVersion: "3.12.0" } });
    if (u.endsWith("clients/add")) {
      writes++;
      const client = JSON.parse(String(init?.body)).client;
      clients.push(client);
      if (hooks.hideAfterAdd) hideInspect = true;
      const hook = hooks.onAdd;
      hooks.onAdd = undefined;
      if (hook) await hook();
      return Response.json({ success: true, obj: null });
    }
    if (u.endsWith("clients/bulkDel")) {
      const body = JSON.parse(String(init?.body));
      bulkDel.push(body);
      for (const email of body.emails) {
        const index = clients.findIndex((c) => c.email === email);
        if (index >= 0) clients.splice(index, 1);
      }
      return Response.json({ success: true, msg: "", obj: { deleted: body.emails.length } });
    }
    if (u.endsWith("inbounds/list")) {
      if (hideInspect) {
        hideInspect = false;
        return Response.json({ success: true, obj: [{
          id: 9, nodeId: null, enable: true, protocol: "vless", port: 443,
          settings: { clients: [] },
        }] });
      }
      return Response.json({ success: true, obj: [{
        id: 9, nodeId: null, enable: true, protocol: "vless", port: 443,
        settings: { clients: [...clients] },
      }] });
    }
    if (u.includes("sub.invalid/links/")) {
      const client = clients.find((c) => u.endsWith(c.subId));
      if (client) return new Response(Buffer.from(
        `vless://${client.id}@vpn.invalid:443?security=tls#dev`,
      ).toString("base64"));
    }
    return Response.json({ success: false });
  };
  const backend = await db.backend.create({
    data: {
      name: slot,
      kind: "3xui",
      enabled: true,
      credentialsRef: `xui:${slot}`,
      baseUrl: profile.base,
      capabilitiesJson: {
        profile: slot, guid, revision, inboundId: 9,
        provider: "default", group: "vpn-users", limit: 1,
      },
    },
  });
  const group = await db.group.upsert({
    where: { providerId_name: { providerId: issuer, name: "vpn-users" } },
    create: { providerId: issuer, name: "vpn-users" },
    update: {},
  });
  const user = await db.user.create({
    data: {
      issuer,
      subject: randomUUID(),
      displayName: "Stale Provision Test",
      identities: { create: { issuer, subject: randomUUID() } },
      role: "USER",
      status: "ACTIVE",
      enabledByPolicy: true,
      policyRevision: policyRevision(config),
    },
  });
  await db.userGroup.create({ data: { userId: user.id, groupId: group.id } });
  const assignment = await db.backendUser.create({
    data: { userId: user.id, backendId: backend.id, desiredStatus: "enabled" },
  });
  const app = await buildApp({
    config,
    db,
    logger: pino({ level: "silent" }),
    oidc: unusedOidc,
    xuiFetch: send,
  });
  const session = await createSession(db, user.id, config.sessionTtlSeconds);
  const cookies = { [config.cookieName]: session.id };
  const csrf = (await app.inject({ url: "/api/me", cookies })).json().csrfToken as string;
  const headers = { "x-csrf-token": csrf };
  async function reserve(title = "Laptop") {
    const res = await app.inject({
      url: "/api/me/devices", method: "POST", cookies, headers,
      payload: { backendId: backend.id, title },
    });
    expect(res.statusCode).toBe(201);
    return res.json().id as number;
  }
  return {
    config, key, guid, issuer, revision, nextRevision, backend, assignment, user,
    app, cookies, headers, clients, bulkDel, hooks, send, reserve,
    writes: () => writes,
  };
}

it("compares an issued device with the panel only on explicit admin request, without repair or secrets", async () => {
  const f = await fixture(`observe_${randomUUID().slice(0,8)}`);
  try {
    const deviceId = await f.reserve();
    expect(await runManagedOnce(db,f.config,f.backend.id,f.send)).toBe("DONE");
    const payload = {deviceId, backendId:f.backend.id};
    const check = (headers = f.headers) => f.app.inject({method:"POST",url:"/api/admin/panels/observe-device",cookies:f.cookies,headers,payload});
    expect((await check()).statusCode).toBe(403);
    await db.user.update({where:{id:f.user.id},data:{role:"ADMIN"}});
    expect((await check({"x-csrf-token":"wrong"})).statusCode).toBe(403);
    const before = await db.vpnDevice.findUniqueOrThrow({where:{id:deviceId}});
    expect((await check()).json()).toEqual({...payload,desired:"enabled",panel:"enabled",member:"not_applicable"});
    f.clients.splice(0);
    expect((await check()).json()).toEqual({...payload,desired:"enabled",panel:"missing",member:"not_applicable"});
    expect(await db.vpnDevice.findUnique({where:{id:deviceId}})).toEqual(before);
    expect(f.writes()).toBe(1);
    expect(f.bulkDel).toHaveLength(0);
  } finally { await f.app.close(); }
});

it("does not dispatch clients/add after losing the lease during panel inspection", async () => {
  const f = await fixture(`expired_${randomUUID().slice(0,8)}`);
  try {
    await f.reserve();
    const send: typeof fetch = async (url, init) => {
      const reply = await f.send(url,init);
      if (String(url).endsWith("inbounds/list")) {
        await db.syncJob.updateMany({where:{backendId:f.backend.id,action:"provision",status:"RUNNING"},
          data:{startedAt:new Date(0)}});
      }
      return reply;
    };
    expect(await runManagedOnce(db,f.config,f.backend.id,send)).toBe("LOST");
    expect(f.writes()).toBe(0);
    expect(await runManagedOnce(db,f.config,f.backend.id,f.send)).toBe("DONE");
    expect(f.writes()).toBe(1);
  } finally { await f.app.close(); }
});

it("stale revision during clients/add keeps the handle, marks issue_failed and cleans up through verified removal", async () => {
  const f = await fixture(`stale_add_${randomUUID().slice(0, 8)}`);
  try {
    const deviceId = await f.reserve();
    f.hooks.onAdd = async () => {
      await db.backend.update({
        where: { id: f.backend.id },
        data: {
          capabilitiesJson: {
            profile: f.config.xuiProfiles![0]!.id,
            guid: f.guid,
            revision: f.nextRevision,
            inboundId: 9,
            provider: "default",
            group: "vpn-users",
            limit: 1,
          },
        },
      });
    };

    expect(await runManagedOnce(db, f.config, f.backend.id, f.send)).toBe("SUPERSEDED");
    const identity = vlessIdentity({ panelGuid: f.guid, deviceId, inboundId: 9 }, f.key);
    expect(f.writes()).toBe(1);
    expect(f.clients).toHaveLength(1);
    expect(await db.syncJob.findMany({
      where: { userId: f.user.id, backendId: f.backend.id, action: "provision" },
    })).toMatchObject([{ status: "SUPERSEDED", lastError: "STALE_INTENT", attempts: 1 }]);
    expect(await db.vpnDevice.findUniqueOrThrow({ where: { id: deviceId } })).toMatchObject({
      desiredStatus: "issue_failed",
      backendResourceId: identity.email,
      confirmedStatus: null,
      subscriptionCiphertext: null,
    });
    expect((await db.vpnDevice.findUniqueOrThrow({ where: { id: deviceId } })).policy)
      .toMatch(/^xui-slot:/);

    const list = await f.app.inject({ url: "/api/me/devices", cookies: f.cookies });
    expect(list.json().panels[0].devices).toEqual([]);
    expect(list.json().panels[0].issued).toEqual([
      { id: deviceId, title: "Laptop", failed: true, pending: false },
    ]);

    const remove = await f.app.inject({
      url: `/api/me/devices/${deviceId}/remove`,
      method: "POST", cookies: f.cookies, headers: f.headers,
    });
    expect(remove.statusCode).toBe(202);
    expect(await db.syncJob.findMany({
      where: { userId: f.user.id, backendId: f.backend.id, action: "provision" },
    })).toHaveLength(1);

    expect(await runManagedOnce(db, f.config, f.backend.id, f.send)).toBe("DONE");
    expect(f.clients).toEqual([]);
    expect(f.bulkDel).toEqual([{ emails: [identity.email], keepTraffic: false }]);
    expect(f.writes()).toBe(1);
    expect(await db.vpnDevice.findUnique({ where: { id: deviceId } })).toBeNull();
  } finally { await f.app.close(); }
});

it("does not mark a device when the job key does not belong to the intent device", async () => {
  const f = await fixture(`stale_key_${randomUUID().slice(0, 8)}`);
  try {
    const first = await f.reserve();
    const other = await db.vpnDevice.create({
      data: {
        userId: f.user.id, backendId: f.backend.id, protocol: "VLESS",
        policy: "xui-slot:other", title: "Other", desiredStatus: "requested",
        backendResourceId: "possible-remote-other",
      },
    });
    const job = await db.syncJob.findFirstOrThrow({
      where: { userId: f.user.id, backendId: f.backend.id, action: "provision" },
    });
    await db.syncJob.update({
      where: { id: job.id },
      data: { payloadJson: { ...(job.payloadJson as object), deviceId: other.id } },
    });

    expect(await runManagedOnce(db, f.config, f.backend.id, f.send)).toBe("FAILED");
    expect(f.writes()).toBe(0);
    expect(await db.syncJob.findUniqueOrThrow({ where: { id: job.id } }))
      .toMatchObject({ status: "FAILED", lastError: "INVALID_INTENT" });
    expect(await db.vpnDevice.findUniqueOrThrow({ where: { id: other.id } }))
      .toMatchObject({ desiredStatus: "requested", backendResourceId: "possible-remote-other" });
    expect((await db.vpnDevice.findUniqueOrThrow({ where: { id: first } })).desiredStatus)
      .toBe("requested");
  } finally { await f.app.close(); }
});

it("stale revision during add never revives a device moved to remove", async () => {
  const f = await fixture(`stale_remove_${randomUUID().slice(0, 8)}`);
  try {
    const deviceId = await f.reserve();
    const identity = vlessIdentity({ panelGuid: f.guid, deviceId, inboundId: 9 }, f.key);
    f.hooks.onAdd = async () => {
      await db.vpnDevice.update({
        where: { id: deviceId },
        data: { desiredStatus: "remove" },
      });
    };

    expect(await runManagedOnce(db, f.config, f.backend.id, f.send)).toBe("SUPERSEDED");
    expect(f.writes()).toBe(1);
    expect(await db.syncJob.findFirstOrThrow({
      where: { userId: f.user.id, backendId: f.backend.id, action: "provision" },
    })).toMatchObject({ status: "SUPERSEDED", lastError: "STALE_INTENT" });
    expect(await db.vpnDevice.findUniqueOrThrow({ where: { id: deviceId } })).toMatchObject({
      desiredStatus: "remove",
      backendResourceId: identity.email,
      confirmedStatus: null,
      subscriptionCiphertext: null,
    });
  } finally { await f.app.close(); }
});

it("lost clients/add response followed by a revision change marks issue_failed without retrying the write", async () => {
  const f = await fixture(`stale_retry_${randomUUID().slice(0, 8)}`);
  try {
    const deviceId = await f.reserve();
    const identity = vlessIdentity({ panelGuid: f.guid, deviceId, inboundId: 9 }, f.key);
    f.hooks.hideAfterAdd = true;

    expect(await runManagedOnce(db, f.config, f.backend.id, f.send)).toBe("PENDING");
    const job = await db.syncJob.findFirstOrThrow({
      where: { userId: f.user.id, backendId: f.backend.id, action: "provision" },
    });
    expect(job).toMatchObject({ status: "PENDING", attempts: 1 });
    expect(f.writes()).toBe(1);
    expect(await db.vpnDevice.findUniqueOrThrow({ where: { id: deviceId } })).toMatchObject({
      desiredStatus: "requested",
      backendResourceId: identity.email,
    });

    f.hooks.hideAfterAdd = false;
    await db.backend.update({
      where: { id: f.backend.id },
      data: {
        capabilitiesJson: {
          profile: f.config.xuiProfiles![0]!.id,
          guid: f.guid,
          revision: f.nextRevision,
          inboundId: 9,
          provider: "default",
          group: "vpn-users",
          limit: 1,
        },
      },
    });
    await db.syncJob.update({ where: { id: job.id }, data: { availableAt: new Date(0) } });

    expect(await runManagedOnce(db, f.config, f.backend.id, f.send)).toBe("SUPERSEDED");
    expect(f.writes()).toBe(1);
    expect(await db.syncJob.findUniqueOrThrow({ where: { id: job.id } }))
      .toMatchObject({ status: "SUPERSEDED", lastError: "STALE_INTENT", attempts: 2 });
    expect(await db.syncJob.count({
      where: { userId: f.user.id, backendId: f.backend.id, action: "provision" },
    })).toBe(1);
    expect(await db.vpnDevice.findUniqueOrThrow({ where: { id: deviceId } })).toMatchObject({
      desiredStatus: "issue_failed",
      backendResourceId: identity.email,
      confirmedStatus: null,
      subscriptionCiphertext: null,
    });
  } finally { await f.app.close(); }
});

it("stale revision before dispatch does not invent a handle and leaves the slot cancellable", async () => {
  const f = await fixture(`stale_pre_${randomUUID().slice(0, 8)}`);
  try {
    const deviceId = await f.reserve();
    await db.backend.update({
      where: { id: f.backend.id },
      data: {
        capabilitiesJson: {
          profile: f.config.xuiProfiles![0]!.id,
          guid: f.guid,
          revision: f.nextRevision,
          inboundId: 9,
          provider: "default",
          group: "vpn-users",
          limit: 1,
        },
      },
    });

    expect(await runManagedOnce(db, f.config, f.backend.id, f.send)).toBe("SUPERSEDED");
    expect(f.writes()).toBe(0);
    expect(await db.vpnDevice.findUniqueOrThrow({ where: { id: deviceId } })).toMatchObject({
      desiredStatus: "requested",
      backendResourceId: null,
    });
    const cancel = await f.app.inject({
      url: `/api/me/devices/${deviceId}`, method: "DELETE",
      cookies: f.cookies, headers: f.headers,
    });
    expect(cancel.statusCode).toBe(204);
    expect(await db.vpnDevice.findUnique({ where: { id: deviceId } })).toBeNull();
  } finally { await f.app.close(); }
});
