import { randomBytes } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { expect, it } from "vitest";
import pino from "pino";
import { buildApp } from "../../src/app.js";
import { runtimeConfig, setupAdmin } from "../../src/services/setup.js";
import { testDatabaseUrl } from "../database.js";

it("activates only approved targets, verifies before rotation and persists no plaintext", async () => {
  const target = {id:"managed_lab", managedToken:true, guid:crypto.randomUUID(), base:"https://panel.invalid/", subBase:"https://sub.invalid/sub/"};
  const env = {DATABASE_URL:testDatabaseUrl(process.env), PUBLIC_URL:"https://portal.invalid",
    SUBSCRIPTION_KEY_HEX:randomBytes(32).toString("hex"), XUI_MANAGED_LAB_KEY:randomBytes(32).toString("hex"),
    XUI_PROFILES:JSON.stringify([target])};
  const db = new PrismaClient({datasourceUrl:env.DATABASE_URL});
  const reset = () => db.portalSetup.update({where:{id:1},data:{passwordHash:null}});
  await reset();
  const config = await runtimeConfig(db,env);
  let calls = 0;
  const app = await buildApp({db,config,logger:pino({level:"silent"}),xuiFetch:async (url,init) => {
    calls++;
    if (new Headers(init?.headers).get("authorization") === "Bearer rejected") return new Response(null,{status:401});
    return Response.json({success:true,obj:String(url).endsWith("/status") ? {panelGuid:target.guid,panelVersion:"3.12.0"} : []});
  }});
  try {
    const password = randomBytes(24).toString("hex");
    await setupAdmin(db,password);
    const login = await app.inject({method:"POST",url:"/auth/local",headers:{origin:env.PUBLIC_URL},payload:{username:"admin",password}});
    const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
    const me = await app.inject({url:"/api/me",headers:{cookie}});
    const headers = {cookie,"x-csrf-token":me.json().csrfToken};
    const catalog = () => app.inject({url:"/api/admin/xui",headers});
    expect((await catalog()).json().targets).toEqual([{id:target.id,revision:null}]);
    const token = randomBytes(32).toString("hex");
    const payload = {profile:target.id,token,revision:null};
    const post = {method:"POST" as const,url:"/api/admin/xui/token",headers,payload};
    expect((await app.inject({...post,headers:{cookie}})).statusCode).toBe(403);
    expect((await app.inject({...post,payload:{...payload,base:target.base}})).statusCode).toBe(400);
    expect(calls).toBe(0);
    const saved = await app.inject(post);
    expect(saved.statusCode).toBe(200);
    expect(calls).toBe(2);
    const revision = saved.json().revision;
    expect((await catalog()).json().profiles).toEqual([target.id]);
    expect((await app.inject(post)).statusCode).toBe(409);
    expect((await app.inject({...post,payload:{...payload,revision,token:"rejected"}})).statusCode).toBe(502);
    expect((await runtimeConfig(db,env)).xuiProfiles?.[0]?.token === token).toBe(true);
    const rotated = randomBytes(32).toString("hex");
    expect((await app.inject({...post,payload:{...payload,revision,token:rotated}})).statusCode).toBe(200);
    expect(config.xuiProfiles?.[0]?.token === rotated).toBe(true);
    const rows = await db.$queryRaw`SELECT * FROM "XuiToken"`;
    const audit = await db.auditEvent.findMany({where:{action:"xui.token"}});
    expect(audit).toHaveLength(2);
    const output = JSON.stringify([rows,audit,saved.body,(await catalog()).body]);
    expect([token,rotated,target.base].some(secret => output.includes(secret))).toBe(false);
    await expect(runtimeConfig(db,{...env,XUI_PROFILES:JSON.stringify([{...target,base:"https://other.invalid/"}])})).rejects.toThrow();
  } finally {
    await app.close();
    await reset();
    await db.$disconnect();
  }
});

it("diagnoses only registered profiles before OIDC setup without exposing upstream data", async () => {
  const guid = "cbe52240-1893-457a-9741-08786a964f75";
  const profile = { id: "editor_lab", guid, base: "https://panel.invalid/", subBase: "https://sub.invalid/sub/" };
  const env = { DATABASE_URL: testDatabaseUrl(process.env), PUBLIC_URL: "https://portal.invalid",
    SUBSCRIPTION_KEY_HEX: randomBytes(32).toString("hex"), XUI_PROFILES: JSON.stringify([profile]),
    XUI_EDITOR_LAB_TOKEN: randomBytes(24).toString("hex"), XUI_EDITOR_LAB_KEY: randomBytes(32).toString("hex") };
  const db = new PrismaClient({ datasourceUrl: env.DATABASE_URL });
  const reset = () => db.portalSetup.update({ where: { id: 1 },
    data: { passwordHash: null, settings: Prisma.DbNull, secret: null, revision: 0 } });
  await reset();
  const config = await runtimeConfig(db, env);
  let status = 200, calls = 0;
  const app = await buildApp({ db, config, logger: pino({ level: "silent" }), xuiFetch: async url => {
    calls++;
    const row = { id: 9, port: 443, enable: true, protocol: "vless", settings: "sensitive" };
    return Response.json({ success: true, obj: String(url).endsWith("/status")
      ? { panelGuid: guid, panelVersion: "3.12.0" } : [row, {...row, id: 10, enable: false}] }, {status});
  }});
  try {
    const password = randomBytes(24).toString("hex");
    await setupAdmin(db, password);
    const login = await app.inject({ method: "POST", url: "/auth/local", headers: { origin: env.PUBLIC_URL },
      payload: { username: "admin", password } });
    const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
    const me = await app.inject({ url: "/api/me", headers: { cookie } });
    const headers = { cookie, "x-csrf-token": me.json().csrfToken };
    const post = { method: "POST" as const, url: "/api/admin/xui/probe", headers, payload: { profile: "editor_lab" } };
    expect((await app.inject({...post, headers: {cookie}})).statusCode).toBe(403);
    expect((await app.inject({...post, payload: {...post.payload, base: profile.base}})).statusCode).toBe(400);
    expect(calls).toBe(0);
    expect((await app.inject(post)).json()).toEqual({version: "3.12.0", total: 2, inbounds: [{id:9,port:443}]});
    const policy = {profile: profile.id, guid, inboundId: 7, provider: "default", group: "staff",
      limit: 1, revision: "8ec55ad6-84d0-41f3-914c-2a83bf073408"};
    const backend = await db.backend.create({data: {kind:"3xui", name:"Office inventory test",
      baseUrl: profile.base, credentialsRef: "xui:editor_lab", enabled: true, capabilitiesJson: policy}});
    try {
      const catalog = await app.inject({url:"/api/admin/xui", headers});
      expect(catalog.body).not.toContain(guid);
      expect(catalog.body).not.toContain(profile.base);
      expect(catalog.body).not.toContain(env.XUI_EDITOR_LAB_TOKEN);
      const panel = catalog.json().panels.find((p: {id:number}) => p.id === backend.id);
      const change = { ...post, url: "/api/admin/xui", payload: { ...panel, enabled:false } };
      const before = calls;
      const disabled = await app.inject(change);
      expect(disabled.statusCode).toBe(200);
      expect((await app.inject(change)).statusCode).toBe(409);
      const rename = {...post, url:"/api/admin/xui/rename", payload:{id:backend.id, revision:disabled.json().revision, name:"Remote office"}};
      expect((await app.inject({...rename, payload:{...rename.payload,enabled:true}})).statusCode).toBe(400);
      expect((await app.inject(rename)).statusCode).toBe(200);
      expect((await app.inject(rename)).statusCode).toBe(409);
      const updated = (await app.inject({url:"/api/admin/xui", headers})).json().panels.find((p: {id:number}) => p.id === backend.id);
      expect(updated.revision).not.toBe(disabled.json().revision);
      expect(updated).not.toHaveProperty("editorRevision");
      expect(calls).toBe(before);
      expect(await db.backend.findUniqueOrThrow({where:{id:backend.id}})).toMatchObject({name:"Remote office", enabled:false,
        capabilitiesJson:{guid, inboundId:7, group:"staff", revision:disabled.json().revision}});
      expect(await db.auditEvent.count({where:{backendId:backend.id, action:"xui.rename"}})).toBe(1);
    } finally {
      await db.backend.delete({where:{id:backend.id}});
    }
    for (const [code, reason] of [[401,"XUI_AUTH"],[403,"XUI_SCOPE"]] as const) {
      status = code;
      const denied = await app.inject(post);
      expect(denied.statusCode).toBe(502);
      expect(denied.json().error.message).toBe(reason);
    }
  } finally {
    await app.close();
    await reset();
    await db.$disconnect();
  }
});