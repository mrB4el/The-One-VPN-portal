import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { lookup } from "node:dns";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import { Agent } from "undici";
import { z } from "zod";
import type { XuiToken } from "@prisma/client";
import { loadProfiles, settings, type Profile } from "../../../services/xui-policy.js";

// Validate at socket lookup, not just at registration (DNS can change).
export function publicAddress(address: string) {
  if (address === "168.63.129.16") return false; // Azure platform virtual IP
  const ip = ipaddr.parse(address);
  return ip.range() === "unicast" && (ip.kind() === "ipv4" || ip.match(ipaddr.parse("2000::"), 3));
}
const agent = new Agent({ connect: { lookup(host, options, done) {
  lookup(host, { ...options, all: true }, (error, rows) => {
    if (error || !rows.length || rows.some(row => !publicAddress(row.address))) {
      done(error ?? new Error("Unapproved address"), "", 0);
      return;
    }
    if (options.all) done(null, rows);
    else done(null, rows[0]!.address, rows[0]!.family);
  });
} } });
export const publicFetch: typeof fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!endpoint(url.split("?")[0]!)) throw Error("Invalid panel endpoint");
  // Node's bundled undici-types and the npm agent differ in their dispatcher types.
  const dispatcher = agent as unknown as NonNullable<RequestInit["dispatcher"]>;
  return fetch(input, { ...init, dispatcher, redirect: "manual" });
};

function endpoint(value: string) {
  const url = URL.parse(value);
  return !!url && url.protocol === "https:" && !url.username && !url.password && url.href === value &&
    !/[?#]/.test(value) && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(url.hostname) && !isIP(url.hostname) &&
    /^\/[A-Za-z0-9_/-]*$/.test(url.pathname);
}
const serviceUrl = z.string().trim().max(512).transform(v=>v.replace(/\/*$/, "/")).refine(endpoint);
export const serviceEdit = z.object({
  profile: settings.shape.profile, revision:z.string().uuid(),
  autoMember:z.literal(true).optional(), memberBase:serviceUrl.optional(), memberKey:z.string().regex(/^[!-~]{1,256}$/).optional(),
  memberCheckBase:serviceUrl.optional(), memberCheckKey:z.string().regex(/^[!-~]{1,256}$/).optional(),
  vlessBase:serviceUrl.optional(),
}).strict().refine(v=>!!v.memberBase===!!v.memberKey && !!v.memberCheckBase===!!v.memberCheckKey &&
  (!v.autoMember || !v.memberBase) && !(v.memberBase && v.memberCheckBase) &&
  !!(v.memberBase || v.memberCheckBase || v.vlessBase || v.autoMember));
export const registration = z.object({
  autoMember:z.literal(true).optional(), id: settings.shape.profile,
  base: z.string().trim().max(512).transform(v => v.replace(/\/*$/, "/"))
    .refine(v => endpoint(v) && !/\/panel\/(?:api\/.*)?$/i.test(v)),
  subBase: z.string().trim().max(1800).transform(v => v.replace(/\/*$/, "/"))
    .refine(v => endpoint(v) && new URL(v).pathname !== "/").optional(),
  memberBase: z.string().trim().max(512).transform(v=>v.replace(/\/*$/, "/")).refine(endpoint).optional(),
  memberKey: z.string().regex(/^[!-~]{1,256}$/).optional(),
  memberCheckBase: z.string().trim().max(512).transform(v=>v.replace(/\/*$/, "/")).refine(endpoint).optional(),
  memberCheckKey: z.string().regex(/^[!-~]{1,256}$/).optional(),
  token: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/),
}).strict().refine(v=>!!v.memberBase===!!v.memberKey && !!v.memberCheckBase===!!v.memberCheckKey &&
  (!v.autoMember || !v.memberBase) && !(v.memberBase && v.memberCheckBase) &&
  v.memberKey!==v.token && v.memberCheckKey!==v.token);

// Separate immutable target and rotatable credential. Bind both records to the profile.
function material(master: string, id: string, revision: string) {
  return Buffer.from(hkdfSync("sha256", Buffer.from(master,"hex"), revision, `portal/xui-profile/v1/${id}`, 32));
}
export function encodeProfile(master: string, target: Profile, revision: string) {
  const { id, guid, base, subBase, key } = target;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", material(master,id,revision), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify({guid,base,subBase,key,autoMember:target.autoMember,vlessBase:target.vlessBase,memberBase:target.memberBase,memberKey:target.memberKey,memberCheckBase:target.memberCheckBase,memberCheckKey:target.memberCheckKey})), cipher.final()]);
  return { id: "@" + id, revision, secret: Buffer.concat([iv,cipher.getAuthTag(),body]).toString("base64") };
}
export function decodeProfile(master: string, row: XuiToken): Profile {
  const id = row.id.slice(1);
  const data = Buffer.from(row.secret,"base64");
  const cipher = createDecipheriv("aes-256-gcm",material(master,id,row.revision),data.subarray(0,12));
  cipher.setAuthTag(data.subarray(12,28));
  const {guid,base,subBase,key,autoMember,vlessBase,memberBase,memberKey,memberCheckBase,memberCheckKey} = JSON.parse(Buffer.concat([cipher.update(data.subarray(28)),cipher.final()]).toString());
  const [target] = loadProfiles({ XUI_PROFILES: JSON.stringify([{id,guid,base,subBase,managedToken:true}]),
    [`XUI_${id.toUpperCase()}_KEY`]: key }, master);
  if (!target || !endpoint(base) || (subBase !== undefined && !endpoint(subBase))) throw Error("Invalid target");
  if ((autoMember!==undefined && (autoMember!==true || memberBase)) || !!memberBase!==!!memberKey || (memberBase && !endpoint(memberBase))) throw Error("Invalid target");
  if (vlessBase!==undefined && (typeof vlessBase!=="string" || !endpoint(vlessBase))) throw Error("Invalid target");
  if (!!memberCheckBase !== !!memberCheckKey || (memberCheckBase && (!endpoint(memberCheckBase) || memberBase))) throw Error("Invalid target");
  return { ...target, portal: true, ...(autoMember ? {autoMember:true} : {}), ...(vlessBase ? {vlessBase} : {}), ...(memberBase ? {memberBase,memberKey} : {}), ...(memberCheckBase ? {memberCheckBase,memberCheckKey} : {}) };
}
export function overlaps(a: Profile, b: Profile) {
  const base = (p: Profile) => new URL(p.base).href.replace(/\/+$/, "");
  return a.id === b.id || a.guid.toLowerCase() === b.guid.toLowerCase() || base(a) === base(b);
}