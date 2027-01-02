import { expect, it, vi } from "vitest";
import { XuiClient } from "../../src/providers/panels/xui.js";
import { member, open } from "../../src/providers/panels/lucx/adapter.js";
import { vlessIdentity } from "../../src/providers/panels/xui-identity.js";
const version = "3.12.0-lucx.431";
const base = "https://panel.invalid/";
const guid = crypto.randomUUID();
const rows = ["csqtt", "awg"].map((protocol,i) => ({id:i+1,protocol,enable:true,port:443,settings:{clients:[]}}));
const send = async (url: string | URL | Request) => Response.json({success:true,obj:String(url).endsWith("status") ? {panelGuid:guid,panelVersion:version} : rows});
it("accepts LucX auxiliary inbounds without selecting them for AWG 3.1", async () => {
  const mixed = ["cover", "awg", "awg", "tproxy", "vless", "vless", "csqtt", "gateway"].map((protocol, i) => ({
    id: i + 1, protocol, enable: i !== 7, port: 443,
    ...(i === 4 ? {nodeId: 1} : {}),
    settings: protocol === "awg" ? {awgVersion: i === 1 ? "3.1" : "3"} : {},
  }));
  const reply = (panelVersion: string): typeof fetch => async url => Response.json({
    success: true, obj: String(url).endsWith("status") ? {panelGuid: guid, panelVersion} : mixed,
  });
  const client = new XuiClient(base, "test", reply(version));
  const inventory = await client.inventory(guid);
  expect(inventory.awg31).toEqual([2]);
  expect(inventory.rows).toHaveLength(mixed.length);
  expect(inventory.rows.every(row => !("settings" in row))).toBe(true);
  await expect(client.monitor(guid, 1)).rejects.toThrow("XUI_TARGET");
  await expect(new XuiClient(base, "test", reply("3.12.0")).inventory(guid)).rejects.toThrow("XUI_RESPONSE");
});
it("discovers LucX without exposing settings",async()=>{
  const inventory = await new XuiClient(base,"test",send).inventory(guid);
  expect(inventory.rows.map(r=>r.protocol)).toEqual(["csqtt","awg"]);
  expect(inventory.rows[0]).not.toHaveProperty("settings");
});
const memberOptions = {memberBase:"https://member.invalid/",memberKey:"test-key"};
const memberRow = {
  name:"portal-user",
  active:true,
  link:"csqtt://" + "x".repeat(90),
  password:"personal",
};
it("rejects ambiguous or shared CSQTT member credentials",async()=>{
  for (const rows of [
    [memberRow, {...memberRow}],
    [memberRow, {...memberRow,name:"other-user"}],
    [memberRow, {...memberRow,name:"other-user",link:"csqtt://" + "y".repeat(90)}],
  ]) {
    const send: typeof fetch = async () => Response.json(rows);
    await expect(member(memberOptions,send,"portal-user")).rejects.toThrow("XUI_SUB_UNVERIFIED");
  }
});
it("rejects inactive and malformed CSQTT member links",async()=>{
  for (const row of [
    {...memberRow,active:false},
    {...memberRow,link:"https://shared.invalid/subscription"},
    {...memberRow,password:""},
  ]) {
    const send: typeof fetch = async () => Response.json([row]);
    await expect(member(memberOptions,send,"portal-user")).rejects.toThrow("XUI_SUB_UNVERIFIED");
  }
});
it("returns an active personal CSQTT member link",async()=>{
  const send: typeof fetch = async (input,init) => {
    expect(String(input)).toBe("https://member.invalid/api/clients");
    expect(new Headers(init?.headers).get("x-api-key")).toBe("test-key");
    return Response.json([memberRow]);
  };
  await expect(member(memberOptions,send,"portal-user")).resolves.toBe(memberRow.link);
});
it("refuses remote VLESS before any client read or mutation",async()=>{
  const calls:string[]=[];
  const transport:typeof fetch=async input=>{
    calls.push(String(input).split("/panel/api/").pop()!);
    if(String(input).endsWith("status")) return send(input);
    return Response.json({success:true,obj:[{id:12,port:443,protocol:"vless",nodeId:8,enable:true}]});
  };
  const c=new XuiClient(base,"test",transport,{protocol:"VLESS",vlessBase:"https://sub.invalid/sub/"});
  await expect(c.ensureVless({panelGuid:guid,deviceId:5,inboundId:12},key)).rejects.toThrow("XUI_TARGET");
  expect(calls).toEqual(["server/status","inbounds/list"]);
});
it("auto member uses only the pinned proxy and the current local inbound webPass",async()=>{
  let secret="synthetic-test", remote=false, calls=0;
  const transport:typeof fetch=async (url,init)=>{
    const path=String(url);
    if(path.endsWith("server/status"))return send(url);
    if(path.endsWith("inbounds/list"))return Response.json({success:true,obj:[{...rows[0],nodeId:remote?2:null,settings:{webPass:secret,password:"shared"}}]});
    if(path.endsWith("clients/list"))return Response.json({success:true,obj:[]});
    if(path==="https://panel.invalid/csqtt-member/api/clients" && new Headers(init?.headers).get("x-api-key")===secret && init?.redirect==="manual") {
      calls++;return Response.json([]);
    }
    throw Error("unexpected call");
  };
  const c=new XuiClient(base,"test",transport,{protocol:"CSQTT",autoMember:true});
  const target={panelGuid:guid,deviceId:5,inboundId:1};
  const identity=vlessIdentity(target,key);
  const check=()=>c.deleteClient(target,key,identity.email);
  await expect(check()).resolves.toEqual({removed:true});
  secret="rotated-test";
  await expect(check()).resolves.toEqual({removed:true});
  secret="";
  await expect(check()).rejects.toThrow();
  remote=true;
  await expect(check()).rejects.toThrow();
  expect(calls).toBe(2);
});
it("keeps the inventory usable next to other LucX protocols", async () => {
  const others = ["telemt", "naive", "olcrtc", "qwdtt", "mrtt", "masterdns", "aivpn", "openflux",
    "mieru", "trusttunnel", "anytls", "wgosocks"].map((protocol, i) => ({id: 100 + i, enable: true, protocol, port: 2000 + i}));
  const send: typeof fetch = async url => Response.json({
    success: true,
    obj: String(url).endsWith("status") ? {panelGuid: guid, panelVersion: "3.13.5-lucx.435"} : [...rows, ...others],
  });
  const inventory = await new XuiClient(base, "test", send).inventory(guid);
  expect(inventory.rows).toHaveLength(rows.length + others.length);
});
it("checks the client API on untested LucX releases without relaxing stock checks", async () => {
  const reply = (panelVersion: string): typeof fetch => async url => Response.json({
    success: true,
    obj: String(url).endsWith("status") ? {panelGuid: guid, panelVersion} : rows,
  });
  const inventory = await new XuiClient(base, "test", reply("3.12.0-lucx.434")).inventory(guid);
  expect(inventory.version).toBe("3.12.0-lucx.434");
  expect(inventory.rows).toHaveLength(2);
  expect((await new XuiClient(base, "test", reply("3.13.5-lucx.435")).inventory(guid)).version).toBe("3.13.5-lucx.435");
  const future = "3.14.0-lucx.451";
  const compatible: typeof fetch = async (url, init) => {
    expect(init?.body).toBeUndefined();
    return String(url).endsWith("clients/list") ? Response.json({success:true,obj:[]}) : reply(future)(url);
  };
  expect((await new XuiClient(base, "test", compatible).inventory(guid)).version).toBe(future);
  await expect(new XuiClient(base, "test", reply(future)).inventory(guid)).rejects.toThrow("XUI_RESPONSE");
  await expect(new XuiClient(base, "test", compatible).inventory("different")).rejects.toThrow("XUI_PANEL");
  await expect(new XuiClient(base, "test", reply("3.14.0")).inventory(guid))
    .rejects.toThrow("XUI_VERSION");
});
it("confirms CSQTT Native removal through the configured panel API", async () => {
  const target = { panelGuid: guid, deviceId: 5, inboundId: 1 };
  const identity = vlessIdentity(target, key);
  let present = true, lucxPresent = true, checks = 0, deleted = false;
  const transport: typeof fetch = async (input, init) => {
    const path = String(input).split("/panel/api/").pop();
    if (path === "clients/list") return Response.json({ success: true, obj: lucxPresent ? [{...identity, uuid: identity.id, inboundIds: [1], enable: true}] : [] });
    if (path === "clients/bulkDel") { lucxPresent = false; deleted = true; return Response.json({ success: true, obj: null }); }
    if (String(input) === "https://member.invalid/api/clients") {
      checks++;
      expect(new Headers(init?.headers).get("x-api-key")).toBe("verify-key");
      return Response.json(present ? [{ ...memberRow, name: identity.email }] : []);
    }
    return send(input);
  };
  const client = new XuiClient(base, "test", transport, { protocol: "CSQTT", native: true,
    memberCheckBase: "https://member.invalid/", memberCheckKey: "verify-key" });
  await expect(client.deleteClient(target, key, identity.email)).rejects.toMatchObject({ message: "XUI_UNCONFIRMED", retryable: true });
  expect(deleted).toBe(true);
  present = false;
  await expect(client.deleteClient(target, key, identity.email)).resolves.toEqual({ removed: true });
  expect(checks).toBeGreaterThanOrEqual(2);
});
it("refuses VLESS, AWG and stock seeding without a subscription base before any panel call", async () => {
  const target = { panelGuid: guid, deviceId: 5, inboundId: 1 };
  const identity = vlessIdentity(target, key);
  const binding = { encryptionKey, userId: 2, backendId: 3, deviceId: 5, assignmentId: 4, version: 0,
    externalResourceId: identity.email };
  for (const variant of [
    { protocol: "VLESS" as const, vlessBase: "https://sub.invalid/sub/" },
    { protocol: "AWG3.1" as const },
    { protocol: "AWG3.0" as const },
  ]) {
    const send = vi.fn(async () => { throw Error("unexpected fetch"); });
    const client = new XuiClient(base, "test", send, variant);
    await expect(client.sealSubscription(target, key, binding, send)).rejects.toThrow("XUI_SUB_CONFIG");
    expect(send).not.toHaveBeenCalled();
  }
  const send = vi.fn(async () => { throw Error("unexpected fetch"); });
  await expect(new XuiClient(base, "test", send).sealSubscription(target, key, binding, send))
    .rejects.toThrow("XUI_SUB_CONFIG");
  expect(send).not.toHaveBeenCalled();
});
const key = "ab".repeat(32);
const encryptionKey = "cd".repeat(32);
const privateKey = Buffer.alloc(32,1).toString("base64");
const conf = `[Interface]
PrivateKey = ${privateKey}
Address = 10.1.0.2/32
HeaderProtectionKey = ${privateKey}
RandomTrailers = on
DisableCookies = on
[Peer]
PublicKey = ${privateKey}
Endpoint = example.org:443
AllowedIPs = 0.0.0.0/0`;
it("native CSQTT waits out shared fallback and never certifies removal",async()=>{
  const target={panelGuid:guid,deviceId:5,inboundId:1}, identity=vlessIdentity(target,key);
  const binding={base,userId:2,backendId:3,deviceId:5,assignmentId:4,version:0,encryptionKey,externalResourceId:identity.email};
  const shared="csqtt://"+"a".repeat(90), personal="csqtt://"+"b".repeat(90);
  let added=false, samples=0, ambiguous=false;
  const transport:typeof fetch=async input=>{
    const path=String(input).split("/panel/api/").pop();
    const ok=(obj:unknown)=>Response.json({success:true,obj});
    if(path==="clients/add") {added=true;return ok(null);}
    if(path==="clients/bulkDel"){added=false;return ok(null);}
    if(path==="clients/list")return ok(added?[{...identity,uuid:identity.id,inboundIds:[1]}]:[]);
    if(path==="inbounds/1/links")return ok([shared+"#base"]);
    if(path===`clients/links/${identity.email}`)return ok(ambiguous?[personal,shared]:[++samples===1?shared+"#alias":personal]);
    return send(input);
  };
  const client=new XuiClient(base,"test",transport,{protocol:"CSQTT",native:true});
  await client.ensureVless(target,key);
  const sealed=await client.sealSubscription(target,key,binding,transport);
  expect(open(encryptionKey,binding,"CSQTT",sealed)).toBe(personal);
  expect(samples).toBeGreaterThanOrEqual(3);
  ambiguous=true;
  await expect(client.sealSubscription(target,key,binding,transport)).rejects.toThrow("XUI_SUB_UNVERIFIED");
  await expect(client.deleteClient(target,key,identity.email)).rejects.toThrow("PANEL_REMOVED_UNVERIFIED");
  expect(added).toBe(false);
  await expect(client.deleteClient(target,key,identity.email)).rejects.toThrow("PANEL_REMOVED_UNVERIFIED");
});
for (const protocol of ["CSQTT","AWG3.1","AWG3.0","VLESS"] as const) {
 it(`issues only verified ${protocol} and confirms deletion`,async()=>{
  const inboundId = protocol === "CSQTT" ? 1 : 2;
  const target = {panelGuid:guid,deviceId:5,inboundId};
  const identity = vlessIdentity(target,key);
  let added = false, verified = false;
  const link = "csqtt://" + "x".repeat(90);
  const transport: typeof fetch = async (input,init) => {
    const path = String(input).split("/panel/api/").pop();
    if (path === "clients/add") added = true;
    if (path === "clients/bulkDel") added = false;
    if (path === "clients/list") return Response.json({success:true,obj:added ? [{...identity,uuid:identity.id,inboundIds:[inboundId],privateKey}] : []});
    if (path === "inbounds/list") return Response.json({success:true,obj:rows.map(r=>({...r,protocol:protocol==="VLESS"?"vless":r.protocol,settings:{awgVersion:protocol==="AWG3.0"?"3":"3.1"}}))});
    if (path === "https://member.invalid/api/clients") {
      expect(new Headers(init?.headers).get("x-api-key")).toBe("test-key");
      return Response.json(added ? [{name:identity.email,active:verified,link,password:"personal"}] : []);
    }
    if (String(input).startsWith("https://sub.invalid/")) {
      if(protocol==="VLESS") return new Response(Buffer.from(`vless://${verified?identity.id:"wrong"}@example.org:443`).toString("base64"));
      const body=protocol==="AWG3.0"?conf.replace("RandomTrailers = on\nDisableCookies = on\n",""):conf;
      return new Response(verified ? body : body.replace("PrivateKey = ","PrivateKey = wrong"));
    }
    return send(input);
  };
  const client = new XuiClient(base,"test",transport,{protocol,vlessBase:"https://sub.invalid/sub/",memberBase:"https://member.invalid/",memberKey:"test-key"});
  const binding = {base:"https://sub.invalid/awg/",encryptionKey,userId:2,backendId:3,deviceId:5,assignmentId:4,version:0,externalResourceId:identity.email};
  await client.ensureVless(target,key);
  await expect(client.sealSubscription(target,key,binding,transport)).rejects.toThrow("XUI_SUB_UNVERIFIED");
  verified = true;
  const sealed = await client.sealSubscription(target,key,binding,transport);
  expect(sealed).toMatch(protocol==="VLESS" ? /^v2[.]/ : /^lx1[.]/);
  expect(sealed).not.toContain(privateKey);
  await client.deleteClient(target,key,identity.email);
  expect(added).toBe(false);
 });
}
