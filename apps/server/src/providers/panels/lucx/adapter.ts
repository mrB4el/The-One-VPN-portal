import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { z } from "zod";
import { ApiError } from "../../../errors.js";
import type { SubscriptionBinding } from "../3xui/subscription.js";
import type { vlessIdentity } from "../xui-identity.js";

export const releases = ["3.12.0-lucx.431", "3.12.0-lucx.434", "3.13.5-lucx.435"] as const;
export const release = releases[releases.length - 1]!;
// The version identifies the API family, not the available operations.
export function isRelease(version: string) {
  return /^\d{1,6}\.\d{1,6}\.\d{1,6}-lucx\.\d{1,9}$/.test(version);
}
export function isTested(version: string) {
  return (releases as readonly string[]).includes(version);
}
export const protocols = z.enum(["CSQTT", "AWG3.1", "AWG3.0", "VLESS"]);
export type Protocol = z.infer<typeof protocols>;
export type Options = {protocol?:Protocol; native?:true; autoMember?:boolean; vlessBase?:string; memberBase?:string; memberKey?:string; memberCheckBase?:string; memberCheckKey?:string};
export function mode(policy: Options, profile: Options): Options {
  return {protocol:policy.protocol, native:policy.native && !profile.autoMember && !profile.memberBase ? true : undefined, autoMember:profile.autoMember, vlessBase:profile.vlessBase, memberBase:profile.memberBase, memberKey:profile.memberKey, memberCheckBase:profile.memberCheckBase, memberCheckKey:profile.memberCheckKey};
}
const invalid = () => new ApiError("BACKEND_UNAVAILABLE", "XUI_SUB_UNVERIFIED", 502, true);
const clients = z.object({success:z.literal(true),obj:z.array(z.object({
  email:z.string(), uuid:z.string().nullish(), subId:z.string().nullish(), enable:z.boolean(),
  inboundIds:z.array(z.number().int()).nullable(), privateKey:z.string().nullish(),
}))});
export function supportsClientList(data: unknown) {
  return clients.safeParse(data).success;
}
// CSQTT members are not present in settings.clients. Check global ownership before bulkDel.
export function owned(data:unknown, id:number, identity:ReturnType<typeof vlessIdentity>) {
  const parsed = clients.safeParse(data);
  if (!parsed.success) throw invalid();
  const matches = parsed.data.obj.filter(c=>c.email.trim().toLowerCase()===identity.email ||
    c.uuid?.toLowerCase()===identity.id || c.subId===identity.subId);
  if (!matches.length) return;
  const c = matches[0]!;
  if (matches.length!==1 || c.email!==identity.email || c.uuid!==identity.id || c.subId!==identity.subId ||
      c.inboundIds?.length!==1 || c.inboundIds[0]!==id) throw new ApiError("CONFLICT","XUI_CONFLICT",409);
  return c;
}
async function read(send:typeof fetch,url:string,key?:string) {
  const res = await send(url,{credentials:"omit",redirect:"manual",signal:AbortSignal.timeout(5000),
    headers:key ? {"x-api-key":key,accept:"application/json"} : {accept:"text/plain"}});
  const type = res.headers.get("content-type")?.split(";")[0]?.toLowerCase();
  if (res.status!==200 || !res.body || type!==(key ? "application/json":"text/plain")) {
    await res.body?.cancel(); throw invalid();
  }
  const reader=res.body.getReader(), chunks:Uint8Array[]=[];
  let length=0;
  for (;;) {
    const {value,done}=await reader.read();
    if (done) break;
    length+=value.byteLength;
    if (length>(key ? 4194304:16384)) { await reader.cancel(); throw invalid(); }
    chunks.push(value);
  }
  return new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks));
}
// Never use a caller-supplied destination for a panel-derived credential.
export function autoEndpoint(panel:string) {
  const url=new URL("/csqtt-member/",panel);
  if(url.protocol!=="https:") throw invalid();
  return url.href;
}
export function autoOptions(panel:string,data:unknown,inboundId:number):Options {
  const list=z.object({success:z.literal(true),obj:z.array(z.object({
    id:z.number(),protocol:z.string(),nodeId:z.number().nullish(),settings:z.unknown(),
  }))}).safeParse(data);
  const rows=list.data?.obj.filter(r=>r.id===inboundId || (r.protocol==="csqtt" && r.nodeId==null));
  const row=rows?.[0];
  if(rows?.length!==1 || !row || row.id!==inboundId || row.protocol!=="csqtt" || row.nodeId!=null) throw invalid();
  const settings=z.object({webPass:z.string().regex(/^[!-~]{1,256}$/),password:z.string().optional()}).safeParse(row.settings);
  if(!settings.success || settings.data.webPass===settings.data.password) throw invalid();
  return {memberBase:autoEndpoint(panel),memberKey:settings.data.webPass};
}
// LucX returns the shared inbound link until its asynchronous member sync completes.
// Compare the opaque payload, ignoring display fragments. Never log any sample.
export async function nativeLink(readShared:()=>Promise<unknown>,readClient:()=>Promise<unknown>) {
  const envelope=z.object({success:z.literal(true),obj:z.tuple([z.string().max(4096)])});
  function link(data:unknown) {
    const parsed=envelope.safeParse(data);
    if (!parsed.success) throw invalid();
    const payload=parsed.data.obj[0].split("#")[0]!;
    if (!/^csqtt:\/\/[A-Za-z0-9_-]{32,2039}$/.test(payload)) throw invalid();
    return payload;
  }
  const shared=link(await readShared());
  let previous:string|undefined;
  for (let attempt=0;attempt<4;attempt++) {
    if (attempt) await new Promise(resolve=>setTimeout(resolve,750));
    const current=link(await readClient());
    if (current===shared) { previous=undefined; continue; }
    if (previous===current) {
      if (link(await readShared())!==shared) throw invalid();
      return current;
    }
    previous=current;
  }
  throw invalid();
}
const members=z.array(z.object({name:z.string(),active:z.boolean(),link:z.string(),password:z.string()}));
function memberAccess(opts:Options) {
  const memberBase = opts.memberCheckBase ?? opts.memberBase;
  const memberKey = opts.memberCheckKey ?? opts.memberKey;
  if (!memberBase?.startsWith("https://") || !memberKey) throw invalid();
  return {memberBase, memberKey};
}
// Do not consume the public subscription: it falls back to the shared inbound credential.
export async function member(opts:Options,send:typeof fetch,email:string) {
  try {
    const access = memberAccess(opts);
    const rows=members.parse(JSON.parse(await read(send,access.memberBase+"api/clients",access.memberKey)));
    const matches=rows.filter(m=>m.name.trim().toLowerCase()===email);
    if (!matches.length) return;
    const row=matches[0]!;
    if (matches.length!==1 || row.name!==email || !row.active || !row.password ||
        rows.some(m=>m!==row && (m.link===row.link || m.password===row.password)) ||
        !/^csqtt:\/\/[A-Za-z0-9_-]{32,2039}$/.test(row.link)) throw invalid();
    return row.link;
  } catch { throw invalid(); }
}
export async function hasMember(opts:Options,send:typeof fetch,email:string) {
  try {
    const access=memberAccess(opts);
    const rows=members.parse(JSON.parse(await read(send,access.memberBase+"api/clients",access.memberKey)));
    const matches=rows.filter(m=>m.name.trim().toLowerCase()===email.trim().toLowerCase());
    if (matches.length > 1) throw invalid();
    return matches.length === 1;
  } catch { throw invalid(); }
}
export async function awg(send:typeof fetch,base:string,subId:string,id:number,secret?:string|null,version:"AWG3.0"|"AWG3.1"="AWG3.1") {
  try {
    if (!secret || !/^[A-Za-z0-9+/]{43}=$/.test(secret) || !base.startsWith("https://")) throw invalid();
    const text=await read(send,base+subId+"?inboundId="+id);
    const fields=new Map<string,string>();
    let section="";
    for (const raw of text.split(/\r?\n/)) {
      const line=raw.trim();
      if (!line || line.startsWith("#")) continue;
      if (!section && line==="[Interface]") {section="Interface";continue;}
      if (section==="Interface" && line==="[Peer]") {section="Peer";continue;}
      const m=/^([A-Za-z0-9]+)\s*=\s*(.+)$/.exec(line);
      if (!m || !section || !/^(?:PrivateKey|Address|DNS|MTU|Jc|Jmin|Jmax|S[1-4]|H[1-4]|I[1-5]|HeaderProtectionKey|RandomTrailers|DisableCookies|ContentPaddingAddition|RekeyAfterTime|RekeyTimeout|RejectAfterTime|KeepaliveTimeout|MaxHandshakeAttempts|PublicKey|PresharedKey|AllowedIPs|Endpoint|PersistentKeepalive)$/.test(m[1]!)) throw invalid();
      const name=section+"."+m[1];
      if (fields.has(name)) throw invalid();
      fields.set(name,m[2]!);
    }
    if (fields.get("Interface.PrivateKey")!==secret || !fields.has("Interface.Address") ||
        !fields.has("Peer.Endpoint") || !fields.has("Peer.AllowedIPs") || !fields.has("Peer.PublicKey") ||
        !fields.has("Interface.HeaderProtectionKey") ||
        (version==="AWG3.1") !== (fields.get("Interface.RandomTrailers")==="on" || fields.get("Interface.DisableCookies")==="on")) throw invalid();
    return text;
  } catch { throw invalid(); }
}
function aad(b:SubscriptionBinding,p:Protocol) {
  return Buffer.from(JSON.stringify(["lucx/1",p,b.userId,b.backendId,b.deviceId,b.assignmentId,b.version,b.externalResourceId]));
}
export function seal(key:string,b:SubscriptionBinding,p:Protocol,text:string) {
  const iv=randomBytes(12), cipher=createCipheriv("aes-256-gcm",Buffer.from(key,"hex"),iv);
  cipher.setAAD(aad(b,p));
  const data=Buffer.concat([cipher.update(text),cipher.final()]);
  return "lx1."+Buffer.concat([iv,cipher.getAuthTag(),data]).toString("base64url");
}
export function open(key:string,b:SubscriptionBinding,p:Protocol,value:string) {
  try {
    if (!/^lx1\.[\w-]{39,22000}$/.test(value)) throw invalid();
    const raw=Buffer.from(value.slice(4),"base64url");
    const cipher=createDecipheriv("aes-256-gcm",Buffer.from(key,"hex"),raw.subarray(0,12));
    cipher.setAAD(aad(b,p)); cipher.setAuthTag(raw.subarray(12,28));
    return Buffer.concat([cipher.update(raw.subarray(28)),cipher.final()]).toString();
  } catch { throw invalid(); }
}
