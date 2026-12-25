// Real-panel device-lifecycle E2E (provision / remove / block / lost-result recovery).
// Runs inside the fixture container alongside a disposable 3X-UI panel.
// Reads the admin token as a single JSON line on stdin; prints one marker per stage.
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { loadConfig } from "./dist/config.js";
import { runManagedOnce } from "./dist/workers/managed-xui.js";
import { policyRevision } from "./dist/services/policy.js";
import { vlessIdentity } from "./dist/providers/panels/xui-identity.js";
import { buildApp } from "./dist/app.js";
import { createSession } from "./dist/services/session.js";
import pino from "pino";

const base = "https://127.0.0.1:2053";
const issuer = "https://e2e.invalid";
const subBase = "https://127.0.0.1:2096/links/";
const key = () => randomBytes(32).toString("hex");
const db = new PrismaClient();
const check = (ok, msg) => { if (!ok) throw new Error("check failed: " + msg); };
const lines = createInterface({ input: process.stdin });
const input = lines[Symbol.asyncIterator]();

const authed = (token, body) => ({
  headers: { authorization: "Bearer " + token, "content-type": "application/json" },
  body: body === undefined ? undefined : JSON.stringify(body),
});

async function e2eInbound(token) {
  const res = await fetch(base + "/panel/api/inbounds/list", { headers: { authorization: "Bearer " + token } });
  check(res.ok, "inbounds/list");
  const body = await res.json();
  const row = body.obj.find((r) => r.remark === "e2e");
  check(body.success && Array.isArray(row?.settings?.clients), "valid e2e inventory");
  return row;
}

async function clientOnPanel(token, email) {
  const inbound = await e2eInbound(token);
  return (inbound.settings?.clients ?? []).some((c) => c.email === email);
}

async function main() {
  check(process.env.DATABASE_URL === "postgresql://postgres@127.0.0.1:5432/lifecycle", "fixture DB");
  const [token, secondToken] = JSON.parse((await input.next()).value);

  // 1. panel GUID + version
  const st = await fetch(base + "/panel/api/server/status", { headers: { authorization: "Bearer " + token } });
  check(st.ok, "panel status");
  const { panelGuid: guid, panelVersion } = (await st.json()).obj;
  check(guid && panelVersion === process.argv[1], "guid + pinned release");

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
  check(add.ok && (await add.json()).success, "inbounds/add");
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

  async function seedUser(subject, status = "ACTIVE") {
    const user = await db.user.create({
      data: {
        issuer, subject, displayName: subject,
        identities: { create: { issuer, subject } },
        role: "USER", status, enabledByPolicy: true, policyRevision: policyRevision(config),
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

  // The actual panel serves the subscription on its own TLS listener.
  const subFetch = async (url, init) => {
    if (String(url).startsWith(subBase)) {
      const headers = new Headers(init.headers);
      check(!headers.has("authorization") && !headers.has("cookie"), "credential isolation");
    }
    return fetch(url, init);
  };

  // Test-only mapping to the second isolated TLS listener; no host ports or external DNS.
  const secondBase = "https://east.invalid/";
  const links = "https://east.invalid:2097/links/";
  const transport = (url, init) => {
    const path = String(url);
    if (path.startsWith(secondBase)) {
      check(new Headers(init.headers).get("authorization") === "Bearer " + secondToken, "token separation");
      return fetch(path.replace(secondBase, "https://127.0.0.1:2054/"),init);
    }
    if (path.startsWith(links)) {
      check(!new Headers(init.headers).has("authorization"), "links isolation");
      return fetch(path.replace(links,"https://127.0.0.1:2097/links/"),init);
    }
    return subFetch(url,init);
  };
  const app = await buildApp({ config, db, xuiFetch: transport, logger: pino({ level: "silent" }) });
  async function session(user) {
    const auth = await createSession(db, user.id, config.sessionTtlSeconds);
    return { cookies: { [config.cookieName]: auth.id }, headers: { "x-csrf-token": auth.csrfToken } };
  }
  async function provision(user, title, fetchImpl = subFetch) {
    const owner = await session(user);
    await db.backendUser.upsert({ where: { userId_backendId: { userId: user.id, backendId } },
      create: { userId: user.id, backendId, desiredStatus: "enabled" }, update: {} });
    const result = await app.inject({ method: "POST", url: "/api/me/devices", ...owner, payload: { backendId, title } });
    check(result.statusCode === 201, "reserve");
    const device = result.json();
    const client = vlessIdentity({ panelGuid: guid, deviceId: device.id, inboundId }, derivationKey);
    const outcome = await runManagedOnce(db, config, backendId, fetchImpl);
    return { device, client, owner, outcome };
  }
  async function revoked(client) {
    check(!await clientOnPanel(token, client.email), "panel removal");
    const response = await fetch(subBase + client.subId, { redirect: "error" });
    check(response.status === 404 || (response.ok && !(await response.text()).trim()), "old subscription rejected");
  }

  const admin = await seedUser("e2e-admin");
  await db.user.update({ where: { id: admin.id }, data: { role: "ADMIN" } });
  const adminSession = await session(admin);
  const probe = await app.inject({ method: "POST", url: "/api/admin/xui/probe", ...adminSession, payload: { profile: "e2e" } });
  const report = probe.json();
  check(probe.statusCode === 200 && report.version === panelVersion && report.inbounds.some(row => row.id === inboundId), "admin probe");
  check(report.revocationIsolation === false, "default restart");
  check(panelVersion === "3.13.0" ? report.mcpEnabled === false : !("mcpEnabled" in report), "MCP off or absent");
  console.log("probe");

  // ---- PROVISION ----
  const u1 = await seedUser("e2e-provision", "PROVISIONING");
  const p1 = await provision(u1, "Laptop");
  check(p1.outcome === "DONE", `provision DONE (got ${p1.outcome})`);
  check(await clientOnPanel(token, p1.client.email), "client created on panel");
  const d1 = await db.vpnDevice.findUniqueOrThrow({ where: { id: p1.device.id } });
  check(d1.confirmedStatus === "enabled" && d1.backendResourceId === p1.client.email, "device enabled + bound");
  check(d1.subscriptionCiphertext && !d1.subscriptionCiphertext.includes(p1.client.subId), "sealed subscription");
  const reveal = (id, actor) => app.inject({ method: "POST", url: `/api/me/subscriptions/${id}/reveal`, ...actor });
  check((await reveal(d1.id, p1.owner)).json().url === subBase + p1.client.subId, "owner reveal");
  console.log("provision");

  const rotated = await app.inject({ method: "POST", url: `/api/me/devices/${d1.id}/rotate`, ...p1.owner });
  check(rotated.statusCode === 202 && (await reveal(d1.id, p1.owner)).statusCode === 404, "old link withheld");
  check(await runManagedOnce(db, config, backendId, subFetch) === "DONE", "rotation revoke");
  await revoked(p1.client);
  check(await runManagedOnce(db, config, backendId, subFetch) === "DONE", "replacement");
  const replacement = await db.vpnDevice.findFirstOrThrow({ where: { userId: u1.id, backendId, title: d1.title } });
  const next = vlessIdentity({ panelGuid: guid, deviceId: replacement.id, inboundId }, derivationKey);
  check(next.id !== p1.client.id && next.subId !== p1.client.subId && await clientOnPanel(token, next.email), "fresh client");
  check((await reveal(replacement.id, p1.owner)).json().url === subBase + next.subId, "replacement reveal");
  console.log("rotate");

  // ---- OWNER REMOVE ----
  const remove = await app.inject({ method: "POST", url: `/api/me/devices/${replacement.id}/remove`, ...p1.owner });
  check(remove.statusCode === 202, "remove queued");
  check((await runManagedOnce(db, config, backendId, subFetch)) === "DONE", "remove DONE");
  await revoked(next);
  check(!await db.vpnDevice.findUnique({ where: { id: replacement.id } }), "device slot freed");
  console.log("remove");

  // ---- BLOCK (suspend all issued devices) ----
  const u2 = await seedUser("e2e-block");
  const p2 = await provision(u2, "Tablet");
  check(p2.outcome === "DONE" && (await clientOnPanel(token, p2.client.email)), "block: device provisioned");
  const sibling = await provision(u2, "Sibling");
  check(sibling.outcome === "DONE" && sibling.client.id !== p2.client.id, "independent sibling");
  const block = await app.inject({ method: "POST", url: `/api/admin/users/${u2.id}/block`, ...adminSession });
  check(block.statusCode === 200, "admin block");
  for (let count = 0; count < 2; count++) {
    check((await runManagedOnce(db, config, backendId, subFetch)) === "DONE", "block suspend DONE");
  }
  for (const issued of [p2, sibling]) {
    await revoked(issued.client);
    check((await db.vpnDevice.findUniqueOrThrow({ where: { id: issued.device.id } })).confirmedStatus === "disabled", "block: disabled");
  }
  console.log("block");

  // ---- LOST RESPONSE (transport loss after the panel write) ----
  // mutateOnce ignores an ambiguous network error and the readback resolves it, so a
  // lost response must still converge to DONE with exactly one client (no duplicate).
  const u3 = await seedUser("e2e-lost-response");
  let lostWrites = 0;
  const lostFetch = async (url, init) => {
    const u = String(url);
    if (u.endsWith("/clients/add")) {
      const response = await fetch(url, init);
      if (response.ok && (await response.json()).success) lostWrites++;
      throw new TypeError("network"); // …then the response is lost
    }
    return subFetch(url, init);
  };
  const p3 = await provision(u3, "Phone", lostFetch);
  check(lostWrites === 1 && p3.outcome === "DONE", `lost response -> DONE via readback (got ${p3.outcome})`);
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
  const a4 = await db.backendUser.create({ data: { userId: u4.id, backendId, desiredStatus: "enabled" } });
  const write = await fetch(base + "/panel/api/clients/add", {
    method: "POST",
    ...authed(token, { client: { email: c4.email, id: c4.id, subId: c4.subId, enable: c4.enable }, inboundIds: [inboundId] }),
  });
  check(write.ok && (await write.json()).success && await clientOnPanel(token, c4.email), "lost lease: client written to panel");
  await db.syncJob.create({
    data: {
      userId: u4.id, backendId, action: "provision", status: "RUNNING",
      startedAt: new Date(Date.now() - 90000), // lease expired
      idempotencyKey: `provision:${a4.id}:${a4.version}:${d4.id}`,
      payloadJson: { assignmentId: a4.id, version: a4.version, revision, deviceId: d4.id },
    },
  });
  check((await runManagedOnce(db, config, backendId, subFetch)) === "DONE", "lost lease -> recovered DONE");
  check((await e2eInbound(token)).settings.clients.filter(c => c.email === c4.email).length === 1, "lost lease: no duplicate");
  const d4now = await db.vpnDevice.findUniqueOrThrow({ where: { id: d4.id } });
  check(d4now.confirmedStatus === "enabled" && d4now.backendResourceId === c4.email, "lost lease: device enabled + bound");
  console.log("lost-lease");

  const { managedWorker } = await import("./dist/providers/panels/3xui/worker.js");
  const workerConfig = structuredClone(config);
  const watcher = managedWorker(db,workerConfig,transport);
  check((await watcher.poll()).length === 1, "static panel only");
  const remote = await transport(secondBase+"panel/api/inbounds/add", {method:"POST", ...authed(secondToken, {
    enable:true, remark:"east", port:18444, protocol:"vless", settings:{clients:[],decryption:"none"},
    streamSettings:{network:"tcp",security:"none"},sniffing:{enabled:false},
  })});
  check(remote.ok && (await remote.json()).success,"second panel VLESS");
  const adminPost = (suffix,payload) => app.inject({method:"POST",url:"/api/admin/xui"+suffix,...adminSession,payload});
  const registered = await adminPost("/profiles",{id:"east",base:secondBase,subBase:links,token:secondToken});
  check(registered.statusCode===201,"register second panel");
  const inventory = (await adminPost("/probe",{profile:"east"})).json();
  const saved = await adminPost("",{profile:"east",name:"East",enabled:true,provider:"default",group:"vpn-users",
    limit:1,inboundId:inventory.inbounds[0].id});
  check(saved.statusCode===200,"enable second panel");
  const east = saved.json().id;
  check((await watcher.poll()).length===2,"worker hot reload");
  await db.backendUser.create({data:{userId:u4.id,backendId:east,desiredStatus:"enabled"}});
  const owner = await session(u4);
  const other = await app.inject({method:"POST",url:"/api/me/devices",...owner,payload:{backendId:east,title:"Watch"}});
  check(other.statusCode===201,"independent quota");
  check(await runManagedOnce(db,workerConfig,east,transport)==="DONE","east provisioning");
  check((await reveal(other.json().id,owner)).json().url.startsWith(links),"second subscription");
  check((await reveal(d4.id,owner)).json().url===subBase+c4.subId,"first subscription unchanged");
  console.log("multi-panel");

  await app.close();
  await db.$disconnect();
  console.log("PASS");
}

main().catch(async () => {
  process.exitCode = 1;
  await db.$disconnect();
});