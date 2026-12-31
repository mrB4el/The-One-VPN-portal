type Config = {kind:"authentik"; origin:string; token:string; allowedGroups?:string[]; roleGroups?:string[]} |
  {kind:"graph"; tenantId:string; clientId:string; clientSecret:string; allowedGroups?:string[]};
export type Result = "ACTIVE" | "DISABLED" | "UNKNOWN";
/** A complete membership: a `watched` name absent from `groups` is a confirmed non-membership. */
export type Membership = {groups:string[]; watched:string[]};
export type Inspection = {status:Result; membership?:Membership};
export interface Directory {
  kind: Config["kind"];
  lookup(id:string):Promise<Result>;
  /** Optional capability: adapters without it can only report account status. */
  inspect?(id:string):Promise<Inspection>;
}
export const guid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

export function objectId(kind:Directory["kind"], value:unknown) {
  if (kind === "graph") return typeof value === "string" && guid.test(value) ? value.toLowerCase() : undefined;
  if (typeof value !== "number" && typeof value !== "string") return undefined;
  return /^[1-9]\d*$/.test(String(value)) && Number.isSafeInteger(Number(value)) ? String(value) : undefined;
}

export function createDirectory(cfg:Config, transport = fetch):Directory {
  let cached: {token:string; until:number} | undefined;
  let pending: Promise<string> | undefined;
  let cooldown = 0;
  async function request(url:string, init:RequestInit) {
    const res = await transport(url,{...init,redirect:"error",signal:AbortSignal.timeout(5000)});
    if (res.status !== 200) {
      if (res.status === 401) cached = undefined;
      if (res.status === 429) {
        const retry = res.headers.get("retry-after") ?? "30";
        const until = /^\d+$/.test(retry) ? Date.now()+Number(retry)*1000 : Date.parse(retry);
        cooldown = Math.max(cooldown,Number.isFinite(until) ? until : Date.now()+30000);
      }
      await res.body?.cancel();
      throw new Error("Directory unavailable");
    }
    return await res.json() as Record<string,unknown>;
  }
  async function acquire(graph:Extract<Config,{kind:"graph"}>) {
    const start = Date.now();
    const data = await request(`https://login.microsoftonline.com/${graph.tenantId}/oauth2/v2.0/token`,{
      method:"POST",body:new URLSearchParams({grant_type:"client_credentials",client_id:graph.clientId,
        client_secret:graph.clientSecret,scope:"https://graph.microsoft.com/.default"}),
    });
    if (typeof data.access_token !== "string" || !data.access_token.trim() || data.token_type !== "Bearer" ||
        typeof data.expires_in !== "number" || !Number.isSafeInteger(data.expires_in) || data.expires_in <= 0) {
      throw new Error("Invalid service credential response");
    }
    cached = {token:data.access_token,until:start+(data.expires_in-60)*1000};
    return cached.token;
  }
  async function inspect(raw:string):Promise<Inspection> {
    const id = objectId(cfg.kind,raw);
    if (!id || cooldown > Date.now()) return {status:"UNKNOWN"};
    try {
      const token = cfg.kind === "authentik" ? cfg.token : cached && cached.until > Date.now() ? cached.token :
        await (pending ??= acquire(cfg).finally(() => { pending = undefined; }));
      const url = cfg.kind === "authentik" ? `${cfg.origin}/api/v3/core/users/${id}/` :
        `https://graph.microsoft.com/v1.0/users/${id}?$select=id,accountEnabled`;
      const data = await request(url,{headers:{Authorization:`Bearer ${token}`}});
      if (cfg.kind === "authentik" ? data.pk !== Number(id) : objectId("graph",data.id) !== id) return {status:"UNKNOWN"};
      const active = cfg.kind === "authentik" ? data.is_active : data.accountEnabled;
      if (active !== true) return {status:active === false ? "DISABLED" : "UNKNOWN"};
      if (cfg.kind === "authentik" && cfg.allowedGroups) {
        const groups = data.groups_obj;
        if (!Array.isArray(groups) || groups.some(g => typeof g?.name !== "string" || !g.name.trim()) ||
            (data.groups !== undefined && (!Array.isArray(data.groups) || data.groups.length !== groups.length))) {
          return {status:"UNKNOWN"};
        }
        if (!groups.some(g => cfg.allowedGroups!.includes(g.name))) return {status:"DISABLED"};
        // groups_obj lists direct groups only. Unless every entry is visibly a root,
        // an absent name may still be an inherited membership.
        const roots = groups.every(g => g.parent === null || (Array.isArray(g.parents) && !g.parents.length));
        return roots ? {status:"ACTIVE",membership:{groups:groups.map(g => g.name as string),
          watched:[...new Set([...cfg.allowedGroups,...cfg.roleGroups ?? []])]}} : {status:"ACTIVE"};
      }
      // Graph group membership is checked in batches of at most 20; an
      // incomplete, paged or unrelated answer never renews access.
      if (cfg.kind === "graph" && cfg.allowedGroups && cfg.allowedGroups.length > 0) {
        const requested = new Set(cfg.allowedGroups);
        let matched = false;
        for (let i = 0; i < cfg.allowedGroups.length; i += 20) {
          const batch = cfg.allowedGroups.slice(i, i + 20);
          const body = await request(`https://graph.microsoft.com/v1.0/users/${id}/checkMemberGroups`, {
            method: "POST", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ groupIds: batch }),
          });
          const value = body.value;
          if (!Array.isArray(value) || Object.hasOwn(body, "@odata.nextLink")) throw new Error("Incomplete membership response");
          for (const g of value) {
            if (typeof g !== "string" || !requested.has(g)) throw new Error("Unrelated membership response");
            if (requested.has(g)) matched = true;
          }
        }
        // checkMemberGroups answers in IDs for the VPN groups only: no name snapshot.
        return {status:matched ? "ACTIVE" : "DISABLED"};
      }
      return {status:"ACTIVE"};
    } catch { return {status:"UNKNOWN"}; } // Never log a token, profile or transport exception.
  }
  return {kind:cfg.kind, inspect, lookup:async raw => (await inspect(raw)).status};
}
