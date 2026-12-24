// Real-panel device-lifecycle E2E (provision / remove / block / lost-result recovery).
// Runs inside the fixture container alongside a disposable 3X-UI v3.12.0 panel.
// Reads the admin token as a single JSON line on stdin; prints one marker per stage.
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { loadConfig } from "./dist/config.js";
import { runManagedOnce } from "./dist/workers/managed-xui.js";
import { policyRevision } from "./dist/services/policy.js";
import { vlessIdentity } from "./dist/providers/panels/xui-identity.js";
import { enqueueSuspensions } from "./dist/services/outbox.js";

const base = "https://127.0.0.1:2053";
const issuer = "https://e2e.invalid";
const subBase = "https://sub.invalid/links/";
const key = () => randomBytes(32).toString("hex");
const db = new PrismaClient();
const check = (ok, msg) => { if (!ok) throw new Error("check failed: " + msg); };
const lines = createInterface({ input: process.stdin });
const input = lines[Symbol.asyncIterator]();
const subMap = new Map(); // subId -> vless uuid

const authed = (token, body) => ({
  headers: { authorization: "Bearer " + token, "content-type": "application/json" },
  body: body === undefined ? undefined : JSON.stringify(body),
});

async function e2eInbound(token) {
  const res = await fetch(base + "/panel/api/inbounds/list", { headers: { authorization: "Bearer " + token } });
  check(res.ok, "inbounds/list");
  const body = await res.json();
  const row = body.obj.find((r) => r.remark === "e2e") ?? body.obj[0];
  check(row, "e2e inbound present");
  return row;
}

async function clientOnPanel(token, email) {
  const inbound = await e2eInbound(token);
  return (inbound.settings?.clients ?? []).some((c) => c.email === email);
}

async function main() {
  const token = JSON.parse((await input.next()).value);

  // 1. panel GUID + version
  const st = await fetch(base + "/panel/api/server/status", { headers: { authorization: "Bearer " + token } });
  check(st.ok, "panel status");
  const { panelGuid: guid, panelVersion } = (await st.json()).obj;
  check(guid && panelVersion === "3.12.0", "guid + 3.12.0");

  // 2. a local enabled VLESS inbound
  const add = await fetch(base + "/panel/api/inbounds/add", {
    method: "POST",
    ...authed(token, {
      enable: true, remark: "e2e", port: 18443, protocol: "vless",
      settings: { clients: [], decryption: "none" },
      streamSettings: { network: "tcp", security: "none" },
      sniffing: { enabled: false },
    }),
  });
  check(add.ok, "inbounds/add");
  const inboundId = (await e2eInbound(token)).id;
  check(inboundId > 0, "inbound id");

  // 3. portal config (static managed token)
  const derivationKey = key();
  const config = loadConfig({
    DATABASE_URL: process.env.DATABASE_URL,
    OIDC_ISSUER_URL: issuer,
    OIDC_CLIENT_ID: "portal-client",
    VPN_ALLOWED_GROUPS: "vpn-users",
    GROUP_ROLE_MAP: "admins:ADMIN",
    XUI_PROFILES: JSON.stringify([{ id: "e2e", guid, base, subBase }]),
    XUI_E2E_TOKEN: token,
    XUI_E2E_KEY: derivationKey,
    SUBSCRIPTION_KEY_HEX: key(),
    SESSION_TTL_SECONDS: "3600",
    RATE_LIMIT_GLOBAL_MAX: "1000000",
    RATE_LIMIT_STRICT_MAX: "1000000",
  });

  // 4. backend + shared panel/profile identity
  const backend = await db.backend.create({
    data: {
      kind: "3xui", enabled: true, name: "E2E", baseUrl: base, credentialsRef: "xui:e2e",
      capabilitiesJson: {
        profile: "e2e", guid, revision: randomUUID(), inboundId,
        provider: "default", group: "vpn-users", limit: 3,
      },
    },
  });
  const backendId = backend.id;
  const revision = backend.capabilitiesJson.revision;

  async function seedUser(subject) {
    const user = await db.user.create({
      data: {
        issuer, subject, displayName: subject,
        identities: { create: { issuer, subject } },
        role: "USER", status: "ACTIVE", enabledByPolicy: true, policyRevision: policyRevision(config),
      },
    });
    const group = await db.group.upsert({
      where: { providerId_name: { providerId: issuer, name: "vpn-users" } },
      create: { providerId: issuer, name: "vpn-users" },
      update: {},
    });
    await db.userGroup.create({ data: { userId: user.id, groupId: group.id } });
    return user;
  }

  // fetch wrapper: real panel for everything, fixture VLESS link for the sub-server
  const subFetch = async (url, init) => {
    const u = String(url);
    if (u.includes("sub.invalid/links/")) {
      const id = subMap.get(u.split("/").pop());
      check(id, "subId -> uuid");
      const body = Buffer.from(`vless://${id}@vpn.invalid:443?security=tls#e2e`).toString("base64");
      return new Response(body, { status: 200, headers: { "content-type": "text/plain" } });
    }
    return fetch(url, init);
  };

  async function provision(user, title, fetchImpl = subFetch) {
    const device = await db.vpnDevice.create({
      data: { userId: user.id, backendId, protocol: "VLESS", policy: "xui-slot:" + randomUUID(), title, desiredStatus: "requested" },
    });
    const client = vlessIdentity({ panelGuid: guid, deviceId: device.id, inboundId }, derivationKey);
    subMap.set(client.subId, client.id);
    const assignment = await db.backendUser.create({ data: { userId: user.id, backendId, desiredStatus: "enabled" } });
    await db.syncJob.create({
      data: {
        userId: user.id, backendId, action: "provision",
        idempotencyKey: `provision:${assignment.id}:${assignment.version}:${device.id}`,
        payloadJson: { assignmentId: assignment.id, version: assignment.version, revision, deviceId: device.id },
      },
    });
    const outcome = await runManagedOnce(db, config, backendId, fetchImpl);
    return { device, client, assignment, outcome };
  }

  // ---- PROVISION ----
  const u1 = await seedUser("e2e-provision");
  const p1 = await provision(u1, "Laptop");
  check(p1.outcome === "DONE", `provision DONE (got ${p1.outcome})`);
  check(await clientOnPanel(token, p1.client.email), "client created on panel");
  const d1 = await db.vpnDevice.findUniqueOrThrow({ where: { id: p1.device.id } });
  check(d1.confirmedStatus === "enabled" && d1.backendResourceId === p1.client.email, "device enabled + bound");
  console.log("provision");

  // ---- REMOVE ----
  await db.$transaction(async (tx) => {
    await tx.backendUser.update({ where: { id: p1.assignment.id }, data: { desiredStatus: "disabled", version: { increment: 1 } } });
  });
  const a1v = (await db.backendUser.findUniqueOrThrow({ where: { id: p1.assignment.id } })).version;
  await db.syncJob.create({
    data: {
      userId: u1.id, backendId, action: "suspend",
      idempotencyKey: `suspend:${p1.assignment.id}:${a1v}:${p1.device.id}`,
      payloadJson: { assignmentId: p1.assignment.id, version: a1v, deviceId: p1.device.id },
    },
  });
  check((await runManagedOnce(db, config, backendId, subFetch)) === "DONE", "remove DONE");
  check(!(await clientOnPanel(token, p1.client.email)), "client removed from panel");
  check((await db.vpnDevice.findUniqueOrThrow({ where: { id: p1.device.id } })).confirmedStatus === "disabled", "device disabled");
  console.log("remove");

  // ---- BLOCK (suspend all issued devices) ----
  const u2 = await seedUser("e2e-block");
  const p2 = await provision(u2, "Tablet");
  check(p2.outcome === "DONE" && (await clientOnPanel(token, p2.client.email)), "block: device provisioned");
  await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: u2.id }, data: { adminBlocked: true } });
    const r = await enqueueSuspensions(tx, u2.id);
    check(r.jobsEnqueued === 1, `one suspend enqueued (got ${r.jobsEnqueued})`);
  });
  check((await runManagedOnce(db, config, backendId, subFetch)) === "DONE", "block suspend DONE");
  check(!(await clientOnPanel(token, p2.client.email)), "block: client removed from panel");
  check((await db.vpnDevice.findUniqueOrThrow({ where: { id: p2.device.id } })).confirmedStatus === "disabled", "block: device disabled");
  console.log("block");

  // ---- LOST RESPONSE (transport loss after the panel write) ----
  // mutateOnce ignores an ambiguous network error and the readback resolves it, so a
  // lost response must still converge to DONE with exactly one client (no duplicate).
  const u3 = await seedUser("e2e-lost-response");
  const lostFetch = async (url, init) => {
    const u = String(url);
    if (u.endsWith("/clients/add")) {
      await fetch(url, init); // the write reaches the panel…
      throw new TypeError("network"); // …then the response is lost
    }
    return subFetch(url, init);
  };
  const p3 = await provision(u3, "Phone", lostFetch);
  check(p3.outcome === "DONE", `lost response -> DONE via readback (got ${p3.outcome})`);
  check(await clientOnPanel(token, p3.client.email), "lost response: client written");
  const inbound3 = await e2eInbound(token);
  const dupes = (inbound3.settings?.clients ?? []).filter((c) => c.email === p3.client.email);
  check(dupes.length === 1, `lost response: no duplicate (got ${dupes.length})`);
  check((await db.vpnDevice.findUniqueOrThrow({ where: { id: p3.device.id } })).confirmedStatus === "enabled", "lost response: device enabled");
  console.log("lost-result");

  // ---- LOST LEASE (worker wrote the client then crashed before recording) ----
  const u4 = await seedUser("e2e-lost-lease");
  const d4 = await db.vpnDevice.create({
    data: { userId: u4.id, backendId, protocol: "VLESS", policy: "xui-slot:" + randomUUID(), title: "Watch", desiredStatus: "requested" },
  });
  const c4 = vlessIdentity({ panelGuid: guid, deviceId: d4.id, inboundId }, derivationKey);
  subMap.set(c4.subId, c4.id);
  const a4 = await db.backendUser.create({ data: { userId: u4.id, backendId, desiredStatus: "enabled" } });
  const write = await fetch(base + "/panel/api/clients/add", {
    method: "POST",
    ...authed(token, { client: { email: c4.email, id: c4.id, subId: c4.subId, enable: c4.enable }, inboundIds: [inboundId] }),
  });
  check(write.ok, "lost lease: client written to panel");
  await db.syncJob.create({
    data: {
      userId: u4.id, backendId, action: "provision", status: "RUNNING",
      startedAt: new Date(Date.now() - 90000), // lease expired
      idempotencyKey: `provision:${a4.id}:${a4.version}:${d4.id}`,
      payloadJson: { assignmentId: a4.id, version: a4.version, revision, deviceId: d4.id },
    },
  });
  check((await runManagedOnce(db, config, backendId, subFetch)) === "DONE", "lost lease -> recovered DONE");
  check(await clientOnPanel(token, c4.email), "lost lease: client present, no duplicate");
  const d4now = await db.vpnDevice.findUniqueOrThrow({ where: { id: d4.id } });
  check(d4now.confirmedStatus === "enabled" && d4now.backendResourceId === c4.email, "lost lease: device enabled + bound");
  console.log("lost-lease");

  console.log("PASS");
  await db.$disconnect();
  process.exit(0);
}

main().catch((e) => {
  console.log("FAIL " + (e && e.message ? e.message : String(e)));
  process.exit(1);
});
