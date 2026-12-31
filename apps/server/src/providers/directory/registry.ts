import { z } from "zod";
import { parseCsvList, parseRoleMap, providers, type AppConfig } from "../../config.js";
import { createDirectory, guid, type Directory } from "./client.js";

const base = z.object({providerId:z.string(),secretRef:z.string().regex(/^DIRECTORY_SECRET_[A-Z0-9_]+$/)});
const entries = z.array(z.discriminatedUnion("kind",[
  base.extend({kind:z.literal("authentik")}).strict(),
  base.extend({kind:z.literal("graph"),clientId:z.string().regex(guid)}).strict(),
]));
const seconds = z.coerce.number().int().min(5).max(86400);
export function loadDirectories(cfg:AppConfig, env = process.env, transport = fetch) {
  try {
    const poll = seconds.parse(env.DIRECTORY_POLL_SECONDS ?? 300);
    const retry = seconds.parse(env.DIRECTORY_RETRY_SECONDS ?? 30);
    const ttl = seconds.parse(env.DIRECTORY_TTL_SECONDS ?? 900);
    if (retry > poll || poll >= ttl) throw new Error();
    const clients = new Map<string,Directory>();
    for (const item of entries.parse(JSON.parse(env.DIRECTORY_PROVIDERS ?? "[]"))) {
      const provider = providers(cfg).find(p => p.id === item.providerId);
      if (!provider) throw new Error();
      const issuer = provider.oidcIssuerUrl;
      const allowedGroups = provider.linkOnly ? undefined : parseCsvList(provider.vpnAllowedGroups);
      const secret = env[item.secretRef];
      if (!issuer || clients.has(issuer) || !secret?.trim()) throw new Error();
      const url = new URL(issuer);
      if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw new Error();
      if (item.kind === "graph") {
        const tenantId = url.pathname.split("/")[1];
        if (!tenantId || !guid.test(tenantId) || issuer !== `https://login.microsoftonline.com/${tenantId}/v2.0`) throw new Error();
        clients.set(issuer,createDirectory({kind:"graph",tenantId,clientId:item.clientId,clientSecret:secret,allowedGroups},transport));
      } else {
        clients.set(issuer,createDirectory({kind:"authentik",origin:url.origin,token:secret,allowedGroups,
          roleGroups:Object.keys(parseRoleMap(provider.groupRoleMap))},transport));
      }
    }
    return {clients,poll,retry,ttl};
  } catch { throw new Error("Invalid directory configuration"); }
}
export type Directories = ReturnType<typeof loadDirectories>;
