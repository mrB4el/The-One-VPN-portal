import { randomBytes } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import pino from "pino";
import { buildApp } from "../../src/app.js";
import { runtimeConfig, setupAdmin } from "../../src/services/setup.js";
import { testDatabaseUrl } from "../database.js";

it("activates only approved targets, verifies before rotation and persists no plaintext", async () => {
  const target = {id:"managed_lab", managedToken:true, guid:crypto.randomUUID(), base:"https://panel.invalid/", subBase:"https://sub.invalid/sub/"};
  const sibling = {...target, id:"second_lab", guid:crypto.randomUUID(),base:"https://second.invalid/"};
  const env = {DATABASE_URL:testDatabaseUrl(process.env), PUBLIC_URL:"https://portal.invalid",
    XUI_SECOND_LAB_KEY:randomBytes(32).toString("hex"),
    SUBSCRIPTION_KEY_HEX:randomBytes(32).toString("hex"), XUI_MANAGED_LAB_KEY:randomBytes(32).toString("hex"),
    XUI_PROFILES:JSON.stringify([target,sibling])};
  const db = new PrismaClient({datasourceUrl:env.DATABASE_URL});
  const reset = () => db.portalSetup.update({where:{id:1},data:{passwordHash:null}});
  await reset();
  const config = await runtimeConfig(db,env);
  let calls = 0;
  let holdEntry: (() => Promise<void>) | undefined;
  const app = await buildApp({db,config,logger:pino({level:"silent"}),xuiFetch:async (url,init) => {
    calls++;
    const hold = holdEntry;
    holdEntry = undefined;
    if (hold) await hold();
    if (new Headers(init?.headers).get("authorization") === "Bearer rejected") return new Response(null,{status:401});
    return Response.json({success:true,obj:String(url).endsWith("/status") ? {panelGuid:String(url).startsWith(sibling.base) ? sibling.guid : target.guid,panelVersion:"3.12.0"} : []});
  }});
  try {
    const password = randomBytes(24).toString("hex");
    await setupAdmin(db,password);
    const login = await app.inject({method:"POST",url:"/auth/local",headers:{origin:env.PUBLIC_URL},payload:{username:"admin",password}});
    const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
    const me = await app.inject({url:"/api/me",headers:{cookie}});
    const headers = {cookie,"x-csrf-token":me.json().csrfToken};
    const catalog = () => app.inject({url:"/api/admin/xui",headers});
    expect((await catalog()).json().targets).toEqual([{id:target.id,revision:null},{id:sibling.id,revision:null}]);
    const token = randomBytes(32).toString("hex");
    const payload = {profile:target.id,token,revision:null};
    const post = {method:"POST" as const,url:"/api/admin/xui/token",headers,payload};
    expect((await app.inject({...post,headers:{cookie}})).statusCode).toBe(403);
    expect((await app.inject({...post,payload:{...payload,base:target.base}})).statusCode).toBe(400);
    expect(calls).toBe(0);
    const saved = await app.inject(post);
    expect(saved.statusCode).toBe(200);
    expect(calls).toBe(3);
    const revision = saved.json().revision;
    expect((await app.inject({...post,url:"/api/admin/xui/profiles/remove",payload:{profile:target.id,revision}})).statusCode).toBe(409);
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
    const peer = {...post,payload:{...payload,profile:sibling.id,token:randomBytes(32).toString("hex")}};
    const active = await app.inject(peer);
    expect(active.statusCode).toBe(200);
    const where = {id:target.id};
    const original = await db.xuiToken.findUniqueOrThrow({where});
    await db.xuiToken.update({where,data:{secret:"invalid"}});
    const probeCalls = calls;
    const check = await app.inject({...post,url:"/api/admin/xui/probe",payload:{profile:target.id}});
    expect(check.statusCode).toBe(400);
    expect(calls).toBe(probeCalls);
    const degraded = await catalog();
    expect(degraded.statusCode).toBe(200);
    expect(degraded.json().profiles).toEqual([sibling.id]);
    expect(degraded.json().targets[0]).toEqual({id:target.id,revision:original.revision,unavailable:true});
    const before = calls;
    expect((await app.inject({...post,payload:{...payload,revision:original.revision}})).statusCode).toBe(409);
    expect(calls).toBe(before);
    expect((await runtimeConfig(db,env)).xuiProfiles?.map(p=>p.id)).toEqual([sibling.id]);
    expect((await app.inject({...peer,payload:{...peer.payload,revision:active.json().revision}})).statusCode).toBe(200);
    await db.xuiToken.update({where,data:{secret:original.secret}});
    const current = (await catalog()).json().targets.find((p:{id:string})=>p.id===target.id).revision;
    // Two administrators submit the same revision while the first panel probe is slow.
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve });
    let arrived!: () => void;
    const firstHeld = new Promise<void>(resolve => { arrived = resolve });
    holdEntry = () => { arrived(); return gate; };
    const first = app.inject({...post,payload:{...payload,revision:current,token:randomBytes(32).toString("hex")}});
    await firstHeld;
    const second = app.inject({...post,payload:{...payload,revision:current,token:randomBytes(32).toString("hex")}});
    release();
    const results = (await Promise.all([first,second])).map(r=>r.statusCode).sort();
    expect(results).toEqual([200,409]);
    expect((await catalog()).json().profiles).toEqual([target.id,sibling.id]);
    // A changed URL must not receive the old credential, including after a restart.
    const mismatched = await runtimeConfig(db,{...env,XUI_PROFILES:JSON.stringify([{...target,base:"https://other.invalid/"}])});
    expect(mismatched.xuiProfiles?.length).toBe(0);
    const latest = (await catalog()).json().targets.find((p:{id:string})=>p.id===target.id).revision;
    const read = db.xuiToken.findMany.bind(db.xuiToken);
    const spy = vi.spyOn(db.xuiToken,"findMany").mockImplementationOnce(read).mockRejectedValueOnce(Error("read offline"));
    const committed = await app.inject({...post,payload:{...payload,revision:latest}});
    // Prisma delegates are proxies; restore the bound implementation, not a missing own property.
    spy.mockImplementation(read);
    expect(committed.statusCode).toBe(200);
    const stored = await db.xuiToken.findUniqueOrThrow({where});
    expect(stored.revision).not.toBe(latest);
    expect(committed.json()).toEqual({revision:stored.revision,activationPending:true});
    expect(config.xuiProfiles?.length).toBe(0);
    expect((await catalog()).json().profiles).toEqual([target.id,sibling.id]);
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
  const extraGuid = crypto.randomUUID();
  let status = 200, calls = 0;
  const app = await buildApp({ db, config, logger: pino({ level: "silent" }),
    panelModules: [{kind:"reference", monitor: {
      supports: b => b.credentialsRef === "reference:lab",
      read: async () => ({online:0, privateField:"internal-only"}),
    }}], xuiFetch: async url => {
    calls++;
    if (String(url).endsWith("/setting/all")) return Response.json({success:true,obj:{
      mcpEnable: true, restartXrayOnClientDisable: false, privateSetting: "do-not-return",
    }});
    if (String(url).endsWith("/clients/onlines")) return Response.json({success:true,obj:["fixture-private","other","other"]});
    if (String(url)==="https://luc.invalid/csqtt-member/api/clients") return Response.json([]);
    if (String(url).startsWith("https://luc.invalid/") || String(url).startsWith("https://lucverify.invalid/")) return Response.json({success:true,obj:String(url).endsWith("/status") ?
      {panelGuid:"dbee1858-31f1-450e-b7f7-75c4d2ec3abb",panelVersion:"3.12.0-lucx.434"} : [
      {id:1,port:443,enable:true,protocol:"awg",settings:{awgVersion:"3.1"}},
      {id:2,port:444,enable:true,protocol:"awg",settings:{awgVersion:"3"}},
      {id:4,port:446,enable:true,protocol:"vless",remark:"office"},
      {id:5,port:447,enable:true,protocol:"vless",nodeId:33,remark:"remote"},
      {id:6,port:448,enable:false,protocol:"gateway"},
      {id:3,port:445,enable:true,protocol:"csqtt",settings:{password:"hidden",webPass:"auto-test-only"}}]});
    if (String(url)==="https://members.invalid/api/clients" || String(url)==="https://verify.invalid/api/clients") return Response.json([]);
    const row = { id: 9, port: 443, enable: true, protocol: "vless", settings: "sensitive" };
    return Response.json({ success: true, obj: String(url).endsWith("/status")
      ? { panelGuid: String(url).startsWith(profile.base) ? guid : extraGuid, panelVersion: "3.13.0" } : [row, {...row, id: 10, enable: false}, {...row,id:7,port:444,up:256,down:512,clientStats:[{email:"fixture-private"}]}] }, {status});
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
    expect((await app.inject(post)).json()).toEqual({version: "3.13.0", mcpEnabled: true, revocationIsolation: true, total: 3, inbounds: [{id:9,port:443},{id:7,port:444}]});
    const payload = { id: "east_test", base: "https://east.invalid/private/", subBase: "https://links.invalid/sub/",
      token: randomBytes(32).toString("hex") };
    const add = { ...post, url: "/api/admin/xui/profiles", payload };
    expect((await app.inject({...add, headers: {cookie}})).statusCode).toBe(403);
    const count = calls;
    for (const base of ["http://east.invalid/", "https://127.0.0.1/", "https://user@east.invalid/"]) {
      expect((await app.inject({...add, payload:{...payload, base}})).statusCode).toBe(400);
    }
    expect(calls).toBe(count);
    const created = await app.inject(add);
    expect(created.statusCode).toBe(201);
    expect(created.json().id).toBe(payload.id);
    expect((await app.inject(add)).statusCode).toBe(409);
    expect((await app.inject({...add,payload:{...payload,id:"west_test",base:"https://west.invalid/"}})).statusCode).toBe(409);
    const index = await app.inject({url:"/api/admin/xui",headers});
    expect(index.json().profiles).toEqual([profile.id,payload.id]);
    const persisted = JSON.stringify(await db.xuiToken.findMany());
    for (const value of [payload.token,payload.base,payload.subBase,extraGuid]) {
      expect([created.body,index.body,persisted].some(text=>text.includes(value))).toBe(false);
    }
    const restored = await runtimeConfig(db,env);
    const extra = restored.xuiProfiles!.find(p=>p.id===payload.id)!;
    expect(extra.token===payload.token && extra.key!==env.XUI_EDITOR_LAB_KEY).toBe(true);
    const rotate = { ...post, url:"/api/admin/xui/token",payload:{profile:payload.id,revision:created.json().revision,token:"replacement"} };
    expect((await app.inject(rotate)).statusCode).toBe(200);
    expect((await app.inject(rotate)).statusCode).toBe(409);
    const again = (await runtimeConfig(db,env)).xuiProfiles!.find(p=>p.id===payload.id)!;
    expect(again.key===extra.key && again.token==="replacement").toBe(true);
    expect((await app.inject({...post,payload:{profile:payload.id}})).statusCode).toBe(200);
    const policy = {profile: profile.id, guid, inboundId: 7, provider: "default", group: "staff",
      accessGroups: [{provider: "default", group: "staff"}],
      limit: 1, revision: "8ec55ad6-84d0-41f3-914c-2a83bf073408"};
    const backend = await db.backend.create({data: {kind:"3xui", name:"Office inventory test",
      baseUrl: profile.base, credentialsRef: "xui:editor_lab", enabled: true, capabilitiesJson: policy}});
    try {
      const catalog = await app.inject({url:"/api/admin/xui", headers});
      expect(catalog.body).not.toContain(guid);
      const live = {...post,url:"/api/admin/xui/retire",payload:{id:backend.id,revision:policy.revision}};
      expect((await app.inject({...live,headers:{cookie}})).statusCode).toBe(403);
      expect((await app.inject(live)).statusCode).toBe(409);
      expect(catalog.body).not.toContain(profile.base);
      expect(catalog.body).not.toContain(env.XUI_EDITOR_LAB_TOKEN);
      const panel = catalog.json().panels.find((p: {id:number}) => p.id === backend.id);
      const remove = {...post,url:"/api/admin/xui/remove",payload:{id:backend.id,revision:panel.revision}};
      expect((await app.inject({...remove,headers:{cookie}})).statusCode).toBe(403);
      expect((await app.inject(remove)).statusCode).toBe(409);
      expect(panel.removalBlocked).toBe("enabled");
      const change = { ...post, url: "/api/admin/xui", payload: { ...panel, enabled:false } };
      const monitor = {...post,url:"/api/admin/panels/monitor",payload:{id:backend.id}};
      const reference = await db.backend.create({data:{kind:"reference", name:"Reference fixture",
        baseUrl:"https://reference.invalid", credentialsRef:"reference:lab"}});
      try {
        const sample = await app.inject({...monitor,payload:{id:reference.id}});
        expect(sample.statusCode).toBe(200);
        expect(sample.json()).toEqual({online:0, checkedAt:expect.any(String), lastSyncedAt:null});
        await db.backend.update({where:{id:reference.id},data:{kind:"unknown",capabilitiesJson:{monitoring:true}}});
        expect((await app.inject({...monitor,payload:{id:reference.id}})).statusCode).toBe(501);
      } finally { await db.backend.delete({where:{id:reference.id}}); }
      const inventory = await app.inject({url:"/api/admin/panels",headers});
      expect(inventory.json().panels.find((row:{id:number})=>row.id === backend.id).capabilities).toEqual({monitoring:true});
      expect(inventory.body).not.toContain(profile.base);
      expect((await app.inject({...monitor,headers:{cookie}})).statusCode).toBe(403);
      expect((await app.inject({...monitor,payload:{id:backend.id,base:profile.base}})).statusCode).toBe(400);
      const sample = await app.inject(monitor);
      expect(sample.statusCode).toBe(200);
      expect(sample.json()).toEqual({up:256,down:512,online:1,enabled:true,checkedAt:expect.any(String),lastSyncedAt:null});
      const before = calls;
      const disabled = await app.inject(change);
      expect(disabled.statusCode).toBe(200);
      expect((await app.inject(monitor)).statusCode).toBe(409);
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
      expect(updated.removalBlocked).toBeNull();
      expect((await app.inject({...remove,payload:{id:backend.id,revision:disabled.json().revision}})).statusCode).toBe(409);
      remove.payload.revision = updated.revision;
      const owner = await db.user.findFirstOrThrow();
      const assignment = await db.backendUser.create({data:{backendId:backend.id,userId:owner.id}});
      expect((await app.inject(remove)).statusCode).toBe(409);
      await db.backendUser.delete({where:{id:assignment.id}});
      const pair = {userId:owner.id,backendId:backend.id};
      const job = await db.syncJob.create({data:{...pair,action:"suspend",status:"FAILED",idempotencyKey:crypto.randomUUID()}});
      expect((await app.inject(remove)).statusCode).toBe(409);
      await db.syncJob.delete({where:{id:job.id}});
      const device = await db.vpnDevice.create({data:{...pair,title:"retained",protocol:"CSQTT",policy:"fixture",desiredStatus:"removed_unverified"}});
      expect((await app.inject(remove)).statusCode).toBe(409);
      await db.vpnDevice.delete({where:{id:device.id}});
      expect((await app.inject(remove)).json()).toEqual({removed:true});
      expect(await db.backend.findUnique({where:{id:backend.id}})).toBeNull();
      expect(await db.auditEvent.count({where:{action:"xui.remove",targetId:String(backend.id)}})).toBe(1);
      const history = await db.auditEvent.findMany({where:{targetType:"backend",targetId:String(backend.id),backendId:null}});
      expect(history.map(e=>e.action)).toEqual(expect.arrayContaining(["xui.rename","xui.update","xui.remove"]));
      expect(calls).toBe(before);
    } finally {
      await db.backend.deleteMany({where:{id:backend.id}});
    }
    const luc = {...payload,id:"luc_test",base:"https://luc.invalid/",subBase:"https://links.invalid/awg/",
      memberBase:"https://members.invalid/",memberKey:randomBytes(20).toString("hex")};
    try {
      const createdLuc=await app.inject({...add,payload:{...luc,memberBase:undefined,memberKey:undefined}});
      expect(createdLuc.statusCode).toBe(201);
      const first=(await app.inject({...post,payload:{profile:luc.id}})).json();
      expect(first.inventory).toHaveLength(6);
      expect(first.inventory).toEqual(expect.arrayContaining([
        expect.objectContaining({id:3,native:true,protocol:"CSQTT"}),expect.objectContaining({id:4,reason:"subscription",remark:"office"}),
        expect.objectContaining({id:5,reason:"remote"}),expect.objectContaining({id:6,reason:"disabled"})]));
      const assign={...post,url:"/api/admin/xui",payload:{profile:luc.id,name:"Native test",protocol:"CSQTT",inboundId:3,
        provider:"*",group:"All",enabled:true,limit:1}};
      expect((await app.inject(assign)).statusCode).toBe(400);
      const accepted=await app.inject({...assign,payload:{...assign.payload,native:true}});
      expect(accepted.statusCode).toBe(200);
      const where={id:accepted.json().id};
      try {
        expect((await db.backend.findUniqueOrThrow({where})).capabilitiesJson).toMatchObject({native:true,protocol:"CSQTT"});
      } finally {await db.backend.delete({where});}
      const edit={...post,url:"/api/admin/xui/services",payload:{profile:luc.id,revision:createdLuc.json().revision,
        memberBase:luc.memberBase,memberKey:luc.memberKey,vlessBase:"https://links.invalid/sub/"}};
      expect((await app.inject({...edit,payload:{...edit.payload,memberKey:undefined}})).statusCode).toBe(400);
      const automatic=await app.inject({...edit,payload:{profile:luc.id,revision:edit.payload.revision,autoMember:true}});
      expect(automatic.statusCode).toBe(200);
      const checked=await app.inject({...post,payload:{profile:luc.id}});
      expect(checked.json().inbounds).toContainEqual({id:3,port:445,protocol:"CSQTT"});
      expect(checked.body).not.toContain("auto-test-only");
      edit.payload.revision=automatic.json().revision;
      expect((await app.inject(edit)).statusCode).toBe(200);
      expect((await app.inject(edit)).statusCode).toBe(409);
      const report=await app.inject({...post,payload:{profile:luc.id}});
      expect(report.json().inbounds).toEqual([{id:1,port:443,protocol:"AWG3.1"},{id:2,port:444,protocol:"AWG3.0"},{id:4,port:446,protocol:"VLESS"},{id:3,port:445,protocol:"CSQTT"}]);
      expect(report.body).not.toContain(luc.memberKey);
      expect(report.json()).toMatchObject({tested:true,lastTested:"3.13.5-lucx.435"});
      expect(report.body).not.toContain("hidden");
    } finally { await db.xuiToken.deleteMany({where:{id:{in:["luc_test","@luc_test"]}}}); }
    const verifyProfile = {id:"luc_verify",base:"https://lucverify.invalid/",subBase:"https://links.invalid/sub/",
      token:randomBytes(32).toString("hex")};
    const addedVerify=await app.inject({...add,payload:verifyProfile});
    expect(addedVerify.statusCode).toBe(201);
    try {
      const verifyKey=randomBytes(20).toString("hex");
      const verifyEdit=await app.inject({...post,url:"/api/admin/xui/services",payload:{
        profile:verifyProfile.id,revision:addedVerify.json().revision,
        memberCheckBase:"https://verify.invalid/",memberCheckKey:verifyKey,
      }});
      expect(verifyEdit.statusCode).toBe(200);
      expect(verifyEdit.body).not.toContain(verifyKey);
      const verifyProbe=await app.inject({...post,payload:{profile:verifyProfile.id}});
      expect(verifyProbe.json().inbounds).toContainEqual({id:3,port:445,protocol:"CSQTT",native:true});
      expect(verifyProbe.body).not.toContain(verifyKey);
      const restoredVerify=(await runtimeConfig(db,env)).xuiProfiles!.find(p=>p.id===verifyProfile.id)!;
      expect(restoredVerify).toMatchObject({memberCheckBase:"https://verify.invalid/",memberCheckKey:verifyKey});
      const conflictEdit=await app.inject({...post,url:"/api/admin/xui/services",payload:{
        profile:verifyProfile.id,revision:verifyEdit.json().revision,
        memberBase:"https://members.invalid/",memberKey:randomBytes(16).toString("hex"),
      }});
      expect(conflictEdit.statusCode).toBe(400);
    } finally { await db.xuiToken.deleteMany({where:{id:{in:["luc_verify","@luc_verify"]}}}); }
    for (const [code, reason] of [[401,"XUI_AUTH"],[403,"XUI_SCOPE"]] as const) {
      status = code;
      const denied = await app.inject(post);
      expect(denied.statusCode).toBe(502);
      expect(denied.json().error.message).toBe(reason);
    }
  } finally {
    await db.xuiToken.deleteMany({where:{id:{in:["@east_test","east_test","@west_test","west_test"]}}});
    await app.close();
    await reset();
    await db.$disconnect();
  }
});

it("allows omitting subBase only for verified local CSQTT on LucX and blocks other protocols", async () => {
  let pause: (() => Promise<void>) | undefined;
  const lucGuid = crypto.randomUUID();
  const stockGuid = crypto.randomUUID();
  const noCsqttGuid = crypto.randomUUID();
  const disabledGuid = crypto.randomUUID();
  const lucRows = [
    { id: 1, port: 443, enable: true, protocol: "awg", settings: { awgVersion: "3.1" } },
    { id: 2, port: 444, enable: true, protocol: "awg", settings: { awgVersion: "3" } },
    { id: 3, port: 445, enable: true, protocol: "csqtt", settings: { password: "hidden" } },
    { id: 4, port: 446, enable: true, protocol: "vless", remark: "office" },
  ];
  const env = { DATABASE_URL: testDatabaseUrl(process.env), PUBLIC_URL: "https://portal.invalid",
    SUBSCRIPTION_KEY_HEX: randomBytes(32).toString("hex"), XUI_PORTAL_PROFILES: "true" };
  const db = new PrismaClient({ datasourceUrl: env.DATABASE_URL });
  const reset = () => db.portalSetup.update({ where: { id: 1 },
    data: { passwordHash: null, settings: Prisma.DbNull, secret: null, revision: 0 } });
  await reset();
  const config = await runtimeConfig(db, env);
  const calls: string[] = [];
  const app = await buildApp({ db, config, logger: pino({ level: "silent" }), xuiFetch: async url => {
    calls.push(String(url));
    const wait = pause;
    pause = undefined;
    if (wait) await wait();
    const u = String(url);
    const panel = (guid: string, version: string, rows: unknown[]) => ({ success: true,
      obj: u.endsWith("/status") ? { panelGuid: guid, panelVersion: version } : rows });
    if (u.startsWith("https://luc.nosub.invalid/")) return Response.json(panel(lucGuid, "3.12.0-lucx.434", lucRows));
    if (u.startsWith("https://stock.nosub.invalid/")) return Response.json(panel(stockGuid, "3.12.0", [
      { id: 9, port: 443, enable: true, protocol: "vless" },
    ]));
    if (u.startsWith("https://nocsqtt.nosub.invalid/")) return Response.json(panel(noCsqttGuid, "3.12.0-lucx.434", [
      { id: 1, port: 443, enable: true, protocol: "awg", settings: { awgVersion: "3.1" } },
      { id: 4, port: 446, enable: true, protocol: "vless", remark: "office" },
    ]));
    if (u.startsWith("https://disabled.nosub.invalid/")) return Response.json(panel(disabledGuid, "3.12.0-lucx.434", [
      { id: 3, port: 445, enable: false, protocol: "csqtt" },
    ]));
    throw Error("unexpected upstream call");
  }});
  try {
    const password = randomBytes(24).toString("hex");
    await setupAdmin(db, password);
    const login = await app.inject({ method: "POST", url: "/auth/local", headers: { origin: env.PUBLIC_URL },
      payload: { username: "admin", password } });
    const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
    const me = await app.inject({ url: "/api/me", headers: { cookie } });
    const headers = { cookie, "x-csrf-token": me.json().csrfToken };
    const create = (payload: Record<string, unknown>) => app.inject({ method: "POST",
      url: "/api/admin/xui/profiles", headers, payload });
    const token = () => randomBytes(32).toString("hex");
    const payload = { id: "luc_nosub", base: "https://luc.nosub.invalid/", token: token() };
    const created = await create(payload);
    expect(created.statusCode).toBe(201);
    expect(created.body).not.toContain(payload.token);
    expect(created.body).not.toContain(payload.base);
    const index = await app.inject({ url: "/api/admin/xui", headers });
    expect(index.json().profiles).toContain(payload.id);
    const removal = {method:"POST" as const, url:"/api/admin/xui/profiles/remove", headers,
      payload:{profile:payload.id, revision:created.json().revision}};
    expect((await app.inject({...removal,headers:{cookie}})).statusCode).toBe(403);
    expect(index.json().targets.find((r:{id:string})=>r.id===payload.id).removalRevision).toBe(removal.payload.revision);
    const restored = (await runtimeConfig(db, env)).xuiProfiles!.find(p => p.id === payload.id)!;
    expect(restored.token).toBe(payload.token);
    expect(restored.subBase).toBeUndefined();
    expect(restored).not.toHaveProperty("subBase");
    const persisted = JSON.stringify(await db.xuiToken.findMany({ where: { id: { in: ["@" + payload.id, payload.id] } } }));
    expect(persisted).not.toContain(payload.base);
    expect(persisted).not.toContain(payload.token);
    expect((await create(payload)).statusCode).toBe(409);
    const probed = await app.inject({ method: "POST", url: "/api/admin/xui/probe", headers,
      payload: { profile: payload.id } });
    expect(probed.json().inventory).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 1, reason: "subscription" }),
      expect.objectContaining({ id: 2, reason: "subscription" }),
      expect.objectContaining({ id: 3, protocol: "CSQTT", native: true }),
      expect.objectContaining({ id: 4, reason: "subscription" }),
    ]));
    expect(probed.json().inbounds).toEqual([{ id: 3, port: 445, protocol: "CSQTT", native: true }]);
    for (const rejected of [
      { id: "stock_nosub", base: "https://stock.nosub.invalid/", token: token() },
      { id: "luc_nocsqtt", base: "https://nocsqtt.nosub.invalid/", token: token() },
      { id: "luc_disabled", base: "https://disabled.nosub.invalid/", token: token() },
    ]) {
      expect((await create(rejected)).statusCode).toBe(400);
    }
    expect(await db.xuiToken.count({ where: { id: { in: [
      "@stock_nosub", "stock_nosub", "@luc_nocsqtt", "luc_nocsqtt", "@luc_disabled", "luc_disabled",
    ] } } })).toBe(0);
    const activate = (payload: Record<string, unknown>) => app.inject({ method: "POST",
      url: "/api/admin/xui", headers, payload });
    const base = { profile: payload.id, name: "LucX CSQTT only", provider: "*", group: "All",
      enabled: true, limit: 1 };
    for (const [protocol, inboundId] of [["AWG3.1", 1], ["AWG3.0", 2], ["VLESS", 4]] as const) {
      expect((await activate({ ...base, protocol, inboundId })).statusCode).toBe(400);
    }
    expect((await activate({ ...base, protocol: "CSQTT", inboundId: 3 })).statusCode).toBe(400);
    const accepted = await activate({ ...base, protocol: "CSQTT", inboundId: 3, native: true });
    expect(accepted.statusCode).toBe(200);
    const where = { id: accepted.json().id };
    try {
      expect(await db.backend.findUniqueOrThrow({ where })).toMatchObject({
        enabled: true, baseUrl: `portal:${payload.id}:${lucGuid}`,
        capabilitiesJson: { profile: payload.id, protocol: "CSQTT", native: true, inboundId: 3 },
      });
      expect((await app.inject(removal)).statusCode).toBe(409);
      await db.backend.update({where,data:{enabled:false}});
      expect((await app.inject(removal)).statusCode).toBe(409);
    } finally { await db.backend.delete({ where }); }
    expect(calls.length).toBeGreaterThan(0);
    const before = calls.length;
    await db.xuiToken.update({where:{id:"@"+payload.id},data:{secret:"broken"}});
    const catalog = async () => (await app.inject({url:"/api/admin/xui",headers})).json().targets.find((r:{id:string})=>r.id===payload.id);
    expect(await catalog()).toMatchObject({unavailable:true,removalRevision:removal.payload.revision});
    expect((await app.inject({...removal,payload:{...removal.payload,revision:crypto.randomUUID()}})).statusCode).toBe(409);
    expect((await app.inject(removal)).json()).toEqual({removed:true});
    expect(await catalog()).toBeUndefined();
    expect(calls.length).toBe(before);
    expect(await db.auditEvent.count({where:{action:"xui.profile.remove",targetId:payload.id}})).toBeGreaterThan(0);
    expect((await create(payload)).statusCode).toBe(201);
    expect((await app.inject(removal)).statusCode).toBe(409);
    const fresh = await catalog();
    expect(fresh.editable).toBe(true);
    // Removal between discovery and the transaction must fence the old assignment.
    let release!: () => void, entered!: () => void;
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    pause = async () => { entered(); await gate; };
    const pending = activate({...base,protocol:"CSQTT",inboundId:3,native:true}).then(r => r.statusCode);
    await waiting;
    try {
      const res = await app.inject({...removal,payload:{profile:payload.id,revision:fresh.removalRevision}});
      expect(res.statusCode).toBe(200);
    } finally { release(); }
    expect(await pending).toBe(409);
    expect(await db.backend.count({where:{credentialsRef:`xui:${payload.id}`}})).toBe(0);
  } finally {
    await db.xuiToken.deleteMany({ where: { id: { in: ["@" + "luc_nosub", "luc_nosub"] } } });
    await app.close();
    await reset();
    await db.$disconnect();
  }
});
