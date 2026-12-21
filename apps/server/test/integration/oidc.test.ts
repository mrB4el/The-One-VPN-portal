import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as jose from "jose";
import http from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import pino from "pino";
import { createOidcService } from "../../src/providers/oidc/client.js";
import { buildApp } from "../../src/app.js";
import { PrismaClient } from "@prisma/client";
import { testDatabaseUrl } from "../database.js";
import { refreshPolicies } from "../../src/services/policy-refresh.js";
import { loadConfig } from "../../src/config.js";
import type { OidcService } from "../../src/auth/flow.js";

const CLIENT_ID = "portal-client";
const KID = "test-key-1";

interface FakeIdp {
  srv: Server;
  issuerUrl: string;
  setNonce(nonce: string): void;
}

let idp: FakeIdp;


/**
 * A throwaway authorization server over plaintext HTTP.
 *
 * It only exists to exercise the OIDC client code path locally; every token
 * check (JWKS signature, iss, aud, exp, nonce) is still enforced by the
 * openid-client library inside completeLogin. The `code` parameter selects
 * the scenario; `setNonce` feeds the flow nonce into the signed ID token so
 * happy-path exchanges validate successfully.
 */
async function startFakeIdp(withKeys = true): Promise<FakeIdp> {
  const pair = await jose.generateKeyPair("ES256");
  const badPair = await jose.generateKeyPair("ES256");
  const jwk = await jose.exportJWK(pair.publicKey);
  jwk.kid = KID;

  let issuerUrl = "";
  let currentNonce = "";

  function sign(claims: Record<string, unknown>, key: CryptoKey): Promise<string> {
    return new jose.SignJWT(claims)
      .setProtectedHeader({ alg: "ES256", kid: KID })
      .sign(key);
  }

  const srv = http.createServer((req, res) => {
    const pathname = (req.url ?? "/").split("?")[0];

    if (pathname === "/.well-known/openid-configuration") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          issuer: issuerUrl,
          authorization_endpoint: `${issuerUrl}/authorize`,
          token_endpoint: `${issuerUrl}/token`,
          jwks_uri: withKeys ? `${issuerUrl}/jwks` : undefined,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["ES256"],
          token_endpoint_auth_methods_supported: ["none"],
          grant_types_supported: ["authorization_code"],
          scopes_supported: ["openid", "profile", "email"],
        }),
      );
      return;
    }

    if (pathname === "/jwks") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ keys: [jwk] }));
      return;
    }

    if (pathname === "/token" && req.method === "POST") {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        void (async () => {
          const body = Buffer.concat(chunks).toString("utf8");
          const form = new URLSearchParams(body);
          const code = form.get("code") ?? "";
          const now = Math.floor(Date.now() / 1000);
          const claims: Record<string, unknown> = {
            iss: issuerUrl,
            aud: CLIENT_ID,
            auth_time: now, email_verified:true,
            iat: now,
            exp: now + 3600,
            sub: "sub-as-default",
            name: "AS Default User",
            email: "as@example.test",
            ak_pk:42, oid:"33333333-3333-3333-3333-333333333333",
            groups: ["vpn-users", "devs"],
            nonce: currentNonce,
          };

          let token: string;
          if (code === "stale") {
            token = await sign({...claims,auth_time:now-3600},pair.privateKey);
          } else if (code === "allow") {
            token = await sign(claims, pair.privateKey);
          } else if (code === "nogroups") {
            token = await sign({ ...claims, groups: [] }, pair.privateKey);
          } else if (code === "missing") {
            token = await sign({ ...claims, groups: undefined }, pair.privateKey);
          } else if (code === "mixed") {
            token = await sign({ ...claims, groups: ["vpn-users", 42] }, pair.privateKey);
          } else if (code === "overage") {
            token = await sign({ ...claims, _claim_names: { groups: "src1" } }, pair.privateKey);
          } else if (code === "hasgroups") {
            token = await sign({ ...claims, hasgroups: true }, pair.privateKey);
          } else if (code === "noname") {
            // REVIEW-003 №5: no name claim; the subject collides with the
            // owner's display name and must never satisfy the hint.
            token = await sign({ ...claims, sub: "AS Default User", name: undefined }, pair.privateKey);
          } else if (code === "wrongnonce") {
            token = await sign({ ...claims, nonce: "not-the-flow-nonce" }, pair.privateKey);
          } else if (code === "expired") {
            token = await sign(
              { ...claims, iat: now - 7200, exp: now - 3600 },
              pair.privateKey,
            );
          } else if (code === "badsig") {
            token = await sign(claims, badPair.privateKey);
          } else {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: "unsupported_code" }));
            return;
          }

          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              access_token: "fake-access-token",
              token_type: "Bearer",
              expires_in: 3600,
              id_token: token,
            }),
          );
        })().catch(() => {
          res.writeHead(500);
          res.end();
        });
      });
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address() as AddressInfo;
  issuerUrl = `http://127.0.0.1:${addr.port}`;

  return {
    srv,
    issuerUrl,
    setNonce(nonce: string) {
      currentNonce = nonce;
    },
  };
}

it("C3 IdP rejects discovery without a JWKS endpoint before redirect", async () => {
  const broken = await startFakeIdp(false);
  try {
    const cfg = loadConfig({DATABASE_URL:testDatabaseUrl(process.env), OIDC_ALLOW_INSECURE:"true",
      OIDC_ISSUER_URL:broken.issuerUrl, OIDC_CLIENT_ID:CLIENT_ID});
    const service = createOidcService(cfg,pino({level:"silent"}));
    await expect(service.beginLogin()).rejects.toThrow();
  } finally { broken.srv.close(); }
});

it("isolates two signed issuers, callback paths, sessions and roles", async () => {
  const second = await startFakeIdp();
  const db = new PrismaClient({datasourceUrl:testDatabaseUrl(process.env)});
  const env = {
    DATABASE_URL:testDatabaseUrl(process.env), OIDC_ALLOW_INSECURE:"true",
    OIDC_ISSUER_URL:idp.issuerUrl, OIDC_CLIENT_ID:CLIENT_ID, VPN_ALLOWED_GROUPS:"vpn-users",
    GROUP_ROLE_MAP:"devs:ADMIN", OIDC_EXTRA_PROVIDERS:JSON.stringify([
      {id:"office",issuer:second.issuerUrl,clientId:CLIENT_ID,allowedGroups:"devs"},
    ]),
  };
  const config = loadConfig(env);
  const app = await buildApp({db, config, logger:pino({level:"silent"})});
  try {
    const begin = async (server: FakeIdp, suffix: string, callback: string) => {
      const res = await app.inject(`/auth/login${suffix}`);
      expect(res.statusCode).toBe(302);
      const target = new URL(res.headers.location!);
      expect(target.origin).toBe(server.issuerUrl);
      expect(target.searchParams.get("redirect_uri")).toBe(config.publicUrl + callback);
      server.setNonce(target.searchParams.get("nonce")!);
      const handle = res.cookies.find(c => c.name === "portal_flow")!.value;
      const headers = { cookie: `portal_flow=${handle}` };
      return (path = callback) => app.inject({url:`${path}?code=allow&state=${target.searchParams.get("state")}`,headers});
    };
    const primary = "/auth/callback", office = primary + "/office";
    expect((await app.inject("/auth/login?provider=missing")).statusCode).toBe(400);
    expect((await app.inject("/auth/login?provider=office&provider=default")).statusCode).toBe(400);
    const wrong = await begin(second,"?provider=office",office);
    expect((await wrong(primary)).statusCode).toBe(403);
    expect((await wrong()).statusCode).toBe(403);
    const a = await begin(idp,"",primary);
    const b = await begin(second,"?provider=office",office);
    const [one,two] = await Promise.all([a(),b()]);
    const session = (reply: typeof one) => {
      expect(reply.statusCode).toBe(302);
      return {cookie:`${config.cookieName}=${reply.cookies.find(c => c.name === config.cookieName)!.value}`};
    };
    const first = session(one), other = session(two);
    const me = (headers:typeof first, url="/api/me") => app.inject({url,headers});
    const m1 = (await me(first)).json().user, m2 = (await me(other)).json().user;
    expect(m1.role).toBe("ADMIN");
    expect(m2.role).toBe("USER");
    expect(m1.id).not.toBe(m2.id);
    expect((await me(other,"/api/me/access")).json().matchedGroup).toBe("devs");
    expect((await me(other,"/api/admin/jobs")).statusCode).toBe(403);
    const path = "/api/admin/idp";
    const csrf = (await me(first)).json().csrfToken;
    const write = (payload:object) => app.inject({url:path,method:"POST",payload,headers:{...first,"x-csrf-token":csrf}});
    const inventory = await me(first,path);
    expect(inventory.statusCode).toBe(200);
    expect(inventory.body).not.toContain(CLIENT_ID);
    expect((await me(other,path)).statusCode).toBe(403);
    const [main, extra] = inventory.json().providers;
    expect(main).toMatchObject({id:"default",canPause:false,paused:false});
    expect(extra).toMatchObject({id:"office",canPause:true,paused:false,callback:config.publicUrl+office});
    const change = {id:"office",revision:extra.revision,label:"Office SSO",paused:true};
    expect((await app.inject({url:path,method:"POST",headers:first,payload:change})).statusCode).toBe(403);
    expect((await write({...change,id:"default",revision:main.revision})).statusCode).toBe(403);
    expect((await write({...change,issuer:"https://other.invalid"})).statusCode).toBe(400);
    expect((await write({...change,label:"<svg>"})).statusCode).toBe(400);
    const inFlight = await begin(second,"?provider=office",office);
    const saved = await Promise.all([write(change),write(change)]);
    expect(saved.map(r=>r.statusCode).sort()).toEqual([200,409]);
    expect((await app.inject("/api/providers")).json()).toEqual({providers:[{id:"default",name:"default"}]});
    expect((await app.inject("/auth/login?provider=office")).statusCode).toBe(403);
    expect((await inFlight()).statusCode).toBe(403);
    expect((await me(other)).statusCode).toBe(200);
    const revision = saved.find(r=>r.statusCode===200)!.json().revision;
    expect((await write({...change,revision,paused:false})).statusCode).toBe(200);
    expect((await app.inject("/api/providers")).json().providers[1]).toEqual({id:"office",name:"Office SSO"});
    expect((await (await begin(second,"?provider=office",office))()).statusCode).toBe(302);
    expect(await db.auditEvent.count({where:{action:"idp.update",targetId:"office"}})).toBe(2);
    await refreshPolicies(db,config);
    expect((await me(other)).statusCode).toBe(200);
    await refreshPolicies(db,loadConfig({...env,OIDC_EXTRA_PROVIDERS:"[]"}));
    expect((await me(other)).statusCode).toBe(401);
    expect((await me(first)).statusCode).toBe(200);
  } finally {
    await app.close(); await db.$disconnect(); second.srv.close();
  }
});

it.each([false,true])("requires dual fresh proof and confirmation before secondary login; preserves owner role and blocks unsafe unlink (browser=%s)", async (browser) => {
  const a = await startFakeIdp(), b = await startFakeIdp();
  const db = new PrismaClient({datasourceUrl:testDatabaseUrl(process.env)});
  const config = loadConfig({DATABASE_URL:testDatabaseUrl(process.env),OIDC_ALLOW_INSECURE:"true",
    OIDC_ISSUER_URL:a.issuerUrl, OIDC_CLIENT_ID:CLIENT_ID, VPN_ALLOWED_GROUPS:"vpn-users",
    OIDC_EXTRA_PROVIDERS:JSON.stringify([{id:"office",issuer:b.issuerUrl,clientId:CLIENT_ID,
      linkOnly:true,allowedGroups:"devs",roleMap:"devs:ADMIN"}])});
  let enabled = true;
  const directories = {ttl:900,retry:30,poll:300,clients:new Map([
    [a.issuerUrl,{kind:"authentik" as const,lookup:async () => "ACTIVE" as const}],
    [b.issuerUrl,{kind:"graph" as const,lookup:async () => enabled ? "ACTIVE" as const : "DISABLED" as const}],
  ])};
  const app = await buildApp({db,config,directories,logger:pino({level:"silent"})});
  let sid = "", csrf = "", confirmation = "";
  const post = (action:string, proof="", token=csrf) => app.inject({method:"POST",url:"/api/me/identities/"+action,
    headers:{cookie:[sid,proof].filter(Boolean).join("; "),"x-csrf-token":token},payload:{provider:"office",confirmation,browser}});
  const cookieOf = (res:any,name="portal_flow") => `${name}=${res.cookies.find((c:any)=>c.name===name)!.value}`;
  const step = (res:any, server:FakeIdp, code="allow", fresh=false) => {
    const start = server === a && res.statusCode !== 302;
    if (start) {
      expect(res.statusCode).toBe(200);
      expect(res.headers.location).toBeUndefined();
      expect(res.headers["cache-control"]).toBe("no-store");
    }
    const u = new URL(start ? res.json().authorizationUrl : res.headers.location);
    expect(u.origin).toBe(server.issuerUrl);
    if (fresh) expect(u.searchParams.get("max_age")).toBe("0");
    server.setNonce(u.searchParams.get("nonce")!);
    const path = new URL(u.searchParams.get("redirect_uri")!).pathname;
    return app.inject({url:`${path}?code=${code}&state=${u.searchParams.get("state")}`,
      headers:{cookie:[sid,cookieOf(res)].filter(Boolean).join("; ")}});
  };
  const login = async (server:FakeIdp) => step(await app.inject(server===a?"/auth/login":"/auth/login?provider=office"),server);
  const authorize = async (server:FakeIdp) => {
    const res = await login(server);
    expect(res.statusCode).toBe(302);
    sid = cookieOf(res,config.cookieName);
    const me = (await app.inject({url:"/api/me",headers:{cookie:sid}})).json();
    csrf = me.csrfToken;
    return me.user;
  };
  try {
    expect((await login(b)).statusCode).toBe(403);
    expect(await db.user.count({where:{issuer:b.issuerUrl}})).toBe(0);
    const owner = await authorize(a);
    if(browser){
      expect((await app.inject('/api/providers')).json()).toEqual({providers:[{id:'default',name:'default'},{id:'office',name:'office'}]});
      expect((await app.inject({url:'/api/me/identities',headers:{cookie:sid}})).json()).toEqual({identities:[{id:'office',name:'office',linked:false}]});
    }
    expect((await post("link","","bad")).statusCode).toBe(403);
    expect((await step(await post("link"),a,"stale",true)).statusCode).toBe(403);
    const swapped = await post("link");
    await authorize(a);
    expect((await step(swapped,a)).statusCode).toBe(403);
    const mismatch = await step(await step(await post("link"),a),b);
    confirmation = "0".repeat(64);
    expect((await post("confirm",cookieOf(mismatch,"portal_confirm"))).statusCode).toBe(403);
    const start = await post("link");
    const target = await step(start,a,"allow",true);
    expect((await step(start,a)).statusCode).toBe(403);
    const callback = await step(target,b,"allow",true);
    const proof = cookieOf(callback,"portal_confirm");
    const peek = () => app.inject({url:'/api/me/identities/preview',headers:{cookie:`${sid}; ${proof}`}});
    if(browser){
      expect(callback.statusCode).toBe(303);
      expect(callback.headers.location).toBe('/me#/confirm');
      const current=sid;
      await authorize(a);
      expect((await peek()).statusCode).toBe(403);
      sid=current;
      csrf=(await app.inject({url:'/api/me',headers:{cookie:sid}})).json().csrfToken;
      expect((await peek()).statusCode).toBe(200);
    }
    const preview=browser ? await peek() : callback;
    expect(preview.json()).toMatchObject({provider:"office",suggested:true});
    expect(await db.externalIdentity.count({where:{userId:owner.id}})).toBe(1);
    confirmation = preview.json().confirmation;
    expect(confirmation).toMatch(/^[a-f0-9]{64}$/);
    const results = await Promise.all([post("confirm",proof),post("confirm",proof)]);
    // Both requests can pass the guard before the winner consumes the proof
    // (403), or the loser may arrive after the winner revoked all sessions (401).
    expect(results.filter(r => r.statusCode === 204)).toHaveLength(1);
    const rejected = results.find(r => r.statusCode !== 204)!;
    expect([[403, "FORBIDDEN"], [401, "SESSION_EXPIRED"]]).toContainEqual([
      rejected.statusCode, rejected.json().error.code,
    ]);
    expect(await db.externalIdentity.count({where:{userId:owner.id,issuer:b.issuerUrl}})).toBe(1);
    expect(await db.auditEvent.count({where:{actorId:String(owner.id),action:"identity.link",success:true}})).toBe(1);
    expect(await db.session.count({where:{userId:owner.id}})).toBe(0);
    expect(await db.authFlow.count({where:{id:confirmation}})).toBe(0);
    const replay = await post("confirm",proof);
    expect(replay.statusCode).toBe(401);
    expect(replay.json().error.code).toBe("SESSION_EXPIRED");
    const old = sid;
    expect(await authorize(b)).toMatchObject({id:owner.id,role:"USER"});
    expect(await db.user.count({where:{issuer:b.issuerUrl}})).toBe(0);
    expect((await app.inject({url:"/api/me",headers:{cookie:old}})).statusCode).toBe(401);
    await db.user.update({where:{id:owner.id},data:{lastSeenAt:new Date(0)}});
    expect((await login(b)).statusCode).toBe(403);
    await authorize(a);
    enabled = false;
    expect((await step(await post("unlink"),a,"allow",true)).statusCode).toBe(403);
    expect((await login(a)).json().error.code).toBe("PROFILE_DISABLED");
    expect(await db.session.count({where:{userId:owner.id}})).toBe(0);
    enabled = true;
    await login(b); // a positive observation alone cannot restore access
    await authorize(a);
    const removed = await step(await post("unlink"),a,"allow",true);
    expect(removed.statusCode).toBe(browser ? 303 : 204);
    if(browser)expect(removed.headers.location).toBe('/me#/login');
    expect((await login(b)).statusCode).toBe(403);
    expect(await db.auditEvent.count({where:{targetId:String(owner.id),action:"identity.unlink",success:true}})).toBe(1);
  } finally { await app.close(); await db.$disconnect(); a.srv.close(); b.srv.close(); }
});

it("never suggests a match from the subject fallback when the target token lacks a name claim (REVIEW-003 №5)", async () => {
  const a = await startFakeIdp();
  const b = await startFakeIdp();
  const db = new PrismaClient({ datasourceUrl: testDatabaseUrl(process.env) });
  const config = loadConfig({
    DATABASE_URL: testDatabaseUrl(process.env),
    OIDC_ISSUER_URL: a.issuerUrl,
    OIDC_CLIENT_ID: CLIENT_ID,
    OIDC_ALLOW_INSECURE: "true",
    VPN_ALLOWED_GROUPS: "vpn-users",
    OIDC_EXTRA_PROVIDERS: JSON.stringify([{ id: "office", issuer: b.issuerUrl,
      clientId: CLIENT_ID, linkOnly: true, allowedGroups: "devs", roleMap: "" }]),
  });
  const directories = { ttl: 900, retry: 30, poll: 300, clients: new Map([
    [a.issuerUrl, { kind: "authentik" as const, lookup: async () => "ACTIVE" as const }],
    [b.issuerUrl, { kind: "graph" as const, lookup: async () => "ACTIVE" as const }],
  ]) };
  const app = await buildApp({ db, config, directories, logger: pino({ level: "silent" }) });
  let sid = "", csrf = "";
  const cookieOf = (res: any, name = "portal_flow") => `${name}=${res.cookies.find((c: any) => c.name === name)!.value}`;
  const step = (res: any, server: FakeIdp, code = "allow", fresh = false) => {
    const start = server === a && res.statusCode !== 302;
    if (start) {
      expect(res.statusCode).toBe(200);
      expect(res.headers.location).toBeUndefined();
    }
    const u = new URL(start ? res.json().authorizationUrl : res.headers.location);
    expect(u.origin).toBe(server.issuerUrl);
    if (fresh) expect(u.searchParams.get("max_age")).toBe("0");
    server.setNonce(u.searchParams.get("nonce")!);
    const path = new URL(u.searchParams.get("redirect_uri")!).pathname;
    return app.inject({ url: `${path}?code=${code}&state=${u.searchParams.get("state")}`,
      headers: { cookie: [sid, cookieOf(res)].filter(Boolean).join("; ") } });
  };
  const login = async (server: FakeIdp) => step(await app.inject(server === a ? "/auth/login" : "/auth/login?provider=office"), server);
  try {
    const res = await login(a);
    expect(res.statusCode).toBe(302);
    sid = cookieOf(res, config.cookieName);
    const me = (await app.inject({ url: "/api/me", headers: { cookie: sid } })).json();
    csrf = me.csrfToken;
    const start = await app.inject({ method: "POST", url: "/api/me/identities/link",
      headers: { cookie: sid, "x-csrf-token": csrf }, payload: { provider: "office" } });
    const target = await step(start, a, "allow", true);
    expect(target.statusCode).toBe(303);
    const preview = await step(target, b, "noname", true);
    expect(preview.statusCode).toBe(200);
    // Same verified email, but the target has no name claim: the subject
    // fallback ("AS Default User") must not be compared as a display name.
    const body = preview.json();
    expect(body).toMatchObject({ provider: "office", suggested: false });
    expect(body.displayName).toBeUndefined();
  } finally { await app.close(); await db.$disconnect(); a.srv.close(); b.srv.close(); }
});

beforeAll(async () => {
  idp = await startFakeIdp();
});

afterAll(async () => {
  await new Promise<void>((resolve) => idp.srv.close(() => resolve()));
});

function makeService(directoryKind?: "authentik" | "graph"): OidcService {
  const cfg = loadConfig({
    // Required by loadConfig but never used here (no DB in this suite).
    DATABASE_URL: "postgresql://***@127.0.0.1:5432/portal?schema=public",
    OIDC_ISSUER_URL: idp.issuerUrl,
    OIDC_CLIENT_ID: CLIENT_ID,
    OIDC_CLIENT_SECRET: "",
    OIDC_ALLOW_INSECURE: "true",
    PUBLIC_URL: "http://localhost:8080",
    LOG_LEVEL: "silent",
  });
  return createOidcService({...cfg,directoryKind}, pino({ level: "silent" }));
}

describe("oidc service (fake AS over plaintext HTTP)", () => {
  it.each([["authentik","42"],["graph","33333333-3333-3333-3333-333333333333"],[undefined,undefined]] as const)("extracts only configured signed directory ID: %s", async (kind,id) => {
    const service = makeService(kind);
    const {flow} = await service.beginLogin();
    idp.setNonce(flow.nonce);
    expect((await service.completeLogin(flow,{code:"allow",state:flow.state})).externalId).toBe(id);
  });
  it("beginLogin builds an authorization URL with PKCE, state and nonce", async () => {
    const service = makeService();
    const { authorizationUrl, flow } = await service.beginLogin();
    const url = new URL(authorizationUrl);
    expect(`${url.origin}${url.pathname}`).toBe(`${idp.issuerUrl}/authorize`);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(url.searchParams.get("state")).toBe(flow.state);
    expect(url.searchParams.get("nonce")).toBe(flow.nonce);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toBe(flow.redirectUri);
    expect(url.searchParams.get("scope")).toContain("openid");
  });

  it("completeLogin validates tokens and normalises claims", async () => {
    const service = makeService();
    const { flow } = await service.beginLogin();
    idp.setNonce(flow.nonce);
    const claims = await service.completeLogin(flow, {
      code: "allow",
      state: flow.state,
    });
    expect(claims.issuer).toBe(idp.issuerUrl);
    expect(claims.subject).toBe("sub-as-default");
    expect(claims.displayName).toBe("AS Default User");
    expect(claims.email).toBe("as@example.test");
    expect(claims.groups).toEqual(["vpn-users", "devs"]);
    expect(claims.active).toBe(true);
  });

  it("treats an explicit empty list as complete", async () => {
    const service = makeService();
    const { flow } = await service.beginLogin();
    idp.setNonce(flow.nonce);
    const claims = await service.completeLogin(flow, {
      code: "nogroups",
      state: flow.state,
    });
    expect(claims.groups).toEqual([]);
    expect(claims.groupsComplete).toBe(true);
  });

  it.each(["missing", "mixed", "overage", "hasgroups"])("does not trust %s groups", async (code) => {
    const service = makeService();
    const { flow } = await service.beginLogin();
    idp.setNonce(flow.nonce);
    const claims = await service.completeLogin(flow, { code, state: flow.state });
    expect(claims.groupsComplete).toBe(false);
    expect(claims.groups).toEqual([]);
  });

  it("rejects a nonce mismatch", async () => {
    const service = makeService();
    const { flow } = await service.beginLogin();
    idp.setNonce(flow.nonce);
    await expect(
      service.completeLogin(flow, { code: "wrongnonce", state: flow.state }),
    ).rejects.toThrow();
  });

  it("rejects an expired ID token", async () => {
    const service = makeService();
    const { flow } = await service.beginLogin();
    idp.setNonce(flow.nonce);
    await expect(
      service.completeLogin(flow, { code: "expired", state: flow.state }),
    ).rejects.toThrow();
  });

  it("rejects a token signed by a key absent from JWKS", async () => {
    const service = makeService();
    const { flow } = await service.beginLogin();
    idp.setNonce(flow.nonce);
    await expect(
      service.completeLogin(flow, { code: "badsig", state: flow.state }),
    ).rejects.toThrow();
  });

  it("refuses plaintext-HTTP discovery when the opt-in is off (default HTTPS-only)", async () => {
    const env = { DATABASE_URL: testDatabaseUrl(process.env), OIDC_ISSUER_URL: idp.issuerUrl,
      OIDC_CLIENT_ID: CLIENT_ID, PUBLIC_URL: "http://localhost:8080" };
    expect(() => loadConfig(env)).toThrow(/OIDC_ISSUER_URL/);
    // Also verify the client independently of startup validation.
    const cfg = loadConfig({ ...env, OIDC_ALLOW_INSECURE: "true" });
    const service = createOidcService({ ...cfg, oidcAllowInsecure: false }, pino({ level: "silent" }));
    await expect(service.beginLogin()).rejects.toThrow(/https/i);
  });
});