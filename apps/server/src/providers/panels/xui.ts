import { fetchAndSeal, type SubscriptionOptions } from "./xui-subscription.js";
import { vlessIdentity, type VlessAssignment } from "./xui-identity.js";
import { z } from "zod";
import { ApiError } from "../../errors.js";

import * as lucx from "./lucx/adapter.js";

type MutationPath = "clients/add" | `clients/update/${string}` | "clients/bulkDel" | "setting/all";

const statusEnvelope = z.object({
  success: z.literal(true),
  obj: z.object({ panelGuid: z.string().optional(), panelVersion: z.string().regex(/^\d+\.\d+\.\d+(?:-lucx\.\d+)?$/) }),
});

// Explicit projection: raw settings, remarks and clientStats may contain secrets.
const inbound = z.object({
  id: z.number().int().safe().positive(),
  nodeId: z.number().int().safe().positive().nullable().default(null),
  enable: z.boolean(),
  protocol: z.enum([
    "vmess", "vless", "trojan", "shadowsocks", "wireguard", "hysteria", "http",
    "mixed", "tunnel", "tun", "mtproto", "amneziawg", "tuic", "masque", "awg", "csqtt",
  ]),
  port: z.number().int().min(0).max(65535),
}).strip();
const ack = z.object({ success: z.literal(true) });
const clientInventory = ack.extend({ obj: z.array(inbound.extend({
  settings: z.object({ clients: z.array(z.object({
    email: z.string(), id: z.string().optional(), subId: z.string().optional(), enable: z.boolean(),
  })) }),
})) });
// LucX auxiliary listeners are inventory only, never provisioning targets.
const lucxInbound = inbound.extend({
  remark: z.string().trim().max(80).regex(/^[\p{L}\p{N} _().-]+$/u).optional().catch(undefined),
  protocol: inbound.shape.protocol.or(z.enum(["cover", "tproxy", "gateway", "telemt", "naive", "olcrtc",
    "qwdtt", "mrtt", "masterdns", "aivpn", "openflux", "mieru", "trusttunnel", "anytls", "wgosocks"])),
});
function inventoryRow(version: string) {
  return lucx.isRelease(version) ? lucxInbound : inbound;
}
function inventoryEnvelope(version: string) {
  return ack.extend({ obj: z.array(inventoryRow(version)) });
}
export type XuiInbound = z.infer<typeof lucxInbound>;

function ownedClientEnabled(
  rows: z.infer<typeof clientInventory>["obj"],
  inboundId: number,
  expected: ReturnType<typeof vlessIdentity>,
): boolean | undefined {
  const conflict = () => new ApiError("CONFLICT", "XUI_CONFLICT", 409);
  if (new Set(rows.map(row => row.id)).size !== rows.length) throw conflict();
  const target = rows.find(row => row.id === inboundId);
  if (!target?.enable || target.nodeId !== null || target.protocol !== "vless" || !target.port) {
    throw failure("XUI_TARGET");
  }
  let found: boolean | undefined;
  for (const row of rows) {
    for (const c of row.settings.clients) {
      if (c.email.trim().toLowerCase() !== expected.email && c.id?.toLowerCase() !== expected.id &&
          c.subId !== expected.subId) continue;
      if (found !== undefined || row !== target || c.email !== expected.email ||
          c.id !== expected.id || c.subId !== expected.subId) throw conflict();
      found = c.enable;
    }
  }
  return found;
}

function failure(message: string, retryable = false) {
  return new ApiError("BACKEND_UNAVAILABLE", message, 502, retryable);
}

async function readJson(response: Response, maxBytes: number): Promise<unknown> {
  const { status, body } = response;
  if (status !== 200 || !body || !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
    await body?.cancel().catch(() => undefined);
    if (status === 401) throw failure("XUI_AUTH");
    if (status === 403) throw failure("XUI_SCOPE");
    if (status >= 400) throw failure("XUI_HTTP", status === 408 || status === 429 || status >= 500);
    throw failure("XUI_RESPONSE");
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw failure("XUI_RESPONSE");
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw failure("XUI_RESPONSE");
  }
}

// Operator-configured panel only. No user-provided request paths or redirects.
export class XuiClient {
  readonly #base: string;
  readonly #token: string;
  static validateBase(base: string) {
    const url = URL.parse(base);
    if (!url || (url.protocol !== "https:" && base !== "http://127.0.0.1:2053") ||
        url.username || url.password || /[?#\\\s]/.test(base)) {
      throw failure("XUI_CONFIG");
    }
    return url;
  }
  constructor(base: string, token: string, private readonly send = fetch, private readonly variant: lucx.Options = {}) {
    const url = XuiClient.validateBase(base);
    if (!/^[A-Za-z0-9_-]{1,256}$/.test(token)) throw failure("XUI_CONFIG");
    this.#base = url.href.replace(/\/+$/, "") + "/panel/api/";
    this.#token = token;
  }

  private async request(path: "server/status" | "inbounds/list" | "clients/list" | `inbounds/${number}/links` | `clients/links/${string}`, body?: never, signal?: AbortSignal): Promise<unknown>;
  private async request(path: MutationPath | "clients/onlines", body: string, signal?: AbortSignal): Promise<unknown>;
  private async request(path: string, body?: string, signal?: AbortSignal) {
    if (signal?.aborted) throw failure("XUI_CANCELLED");
    const timeout = AbortSignal.timeout(5000);
    try {
      const response = await this.send(this.#base + path, {
        method: body === undefined ? "GET" : "POST", body, redirect: "manual", credentials: "omit",
        headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), authorization: `Bearer ${this.#token}`, accept: "application/json" },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      const data = await readJson(response, path === "clients/list" ? 4194304 : path === "inbounds/list" || path === "setting/all" ? 1024 * 1024 : 64 * 1024);
      if (signal?.aborted) throw failure("XUI_CANCELLED");
      return data;
    } catch (error) {
      if (signal?.aborted) throw failure("XUI_CANCELLED");
      if (error instanceof ApiError) throw error;
      throw failure("XUI_NETWORK", true);
    }
  }

  // Always verify via readback after this returns, including on ambiguous transport loss.
  private async mutateOnce(path: MutationPath, body: object, signal?: AbortSignal) {
    try {
      const response = await this.request(path, JSON.stringify(body), signal);
      if (!ack.safeParse(response).success) throw failure("XUI_RESPONSE");
    } catch (error) {
      if (!(error instanceof ApiError) || error.message !== "XUI_NETWORK") throw error;
    }
  }

  async listInbounds(expectedGuid?:string): Promise<XuiInbound[]> {
    return (await this.inventory(expectedGuid)).rows;
  }

  async monitor(guid: string, inboundId: number) {
    const status = await this.checkedStatus();
    if (status.panelGuid !== guid) throw failure("XUI_PANEL");
    const stats = z.object({ email: z.string().min(1) });
    const bytes = z.number().int().safe().nonnegative().catch(-1);
    const projection = inventoryRow(status.panelVersion).extend({
      up: bytes, down: bytes, clientStats: z.array(stats).nullable().catch(null),
    });
    const list = ack.extend({ obj: z.array(projection) }).safeParse(await this.request("inbounds/list"));
    if (!list.success) throw failure("XUI_RESPONSE");
    const matches = list.data.obj.filter(row => row.id === inboundId);
    const row = matches[0];
    if (matches.length !== 1 || !row || row.nodeId !== null || row.protocol !== (this.variant.protocol === "CSQTT" ? "csqtt" : this.variant.protocol && this.variant.protocol!=="VLESS" ? "awg" : "vless")) throw failure("XUI_TARGET");
    // Online is panel-wide. Intersect locally; never return client identifiers.
    let online: number | null = null;
    if (row.clientStats) {
      const members = new Set(row.clientStats.map(client => client.email));
      try {
        const result = ack.extend({obj: z.array(z.string().min(1))}).safeParse(
          await this.request("clients/onlines", "{}"),
        );
        if (result.success) online = new Set(result.data.obj.filter(email => members.has(email))).size;
      } catch (error) {
        if (!(error instanceof ApiError) || error.message === "XUI_AUTH") throw error;
      }
    }
    return { enabled: row.enable, online, up: row.up < 0 ? null : row.up, down: row.down < 0 ? null : row.down };
  }

  async inventory(expectedGuid?: string) {
    const status = await this.checkedStatus();
    if(expectedGuid !== undefined && expectedGuid !== status.panelGuid) throw failure("XUI_PANEL");
    const data = await this.request("inbounds/list");
    const parsed = inventoryEnvelope(status.panelVersion).safeParse(data);
    if (!parsed.success) throw failure("XUI_RESPONSE");
    const rows: XuiInbound[] = parsed.data.obj;
    if (new Set(rows.map(row => row.id)).size !== rows.length) throw failure("XUI_RESPONSE");
    // A compatible inventory alone does not establish access to the ownership API.
    if (lucx.isRelease(status.panelVersion) && !lucx.isTested(status.panelVersion) &&
        !lucx.supportsClientList(await this.request("clients/list"))) throw failure("XUI_RESPONSE");
    const awg31 = lucx.isRelease(status.panelVersion) ? this.awgIds(data) : [];
    const awg30 = lucx.isRelease(status.panelVersion) ? this.awgIds(data,"3") : [];
    return { version: status.panelVersion, rows, ...(awg30.length ? {awg30} : {}), ...(awg31.length ? {awg31} : {}) };
  }

  private awgIds(data:unknown, version="3.1") {
    const list = z.object({obj:z.array(z.object({id:z.number(),protocol:z.string(),
      settings:z.object({awgVersion:z.string().optional()}).nullish()}))}).safeParse(data);
    return list.data?.obj.filter(r=>r.protocol==="awg" && r.settings?.awgVersion===version).map(r=>r.id) ?? [];
  }

  private async memberOptions(guid:string,inboundId:number,signal?:AbortSignal) {
    if (!this.variant.autoMember) return this.variant;
    const status=await this.checkedStatus(signal);
    if(status.panelGuid!==guid || !lucx.isRelease(status.panelVersion)) throw failure("XUI_PANEL");
    const data=await this.request("inbounds/list",undefined,signal);
    return lucx.autoOptions(this.#base,data,inboundId);
  }

  async checkMember(guid:string,inboundId:number,email:string,signal?:AbortSignal) {
    return lucx.member(await this.memberOptions(guid,inboundId,signal),this.send,email);
  }

  async memberPresent(guid:string,inboundId:number,email:string,signal?:AbortSignal) {
    return lucx.hasMember(await this.memberOptions(guid,inboundId,signal),this.send,email);
  }

  private async lucxState(target:VlessAssignment, client:ReturnType<typeof vlessIdentity>, signal?:AbortSignal, cleanup=false) {
    const status=await this.checkedStatus(signal);
    if (!lucx.isRelease(status.panelVersion) || status.panelGuid!==target.panelGuid) throw failure("XUI_PANEL");
    const data=await this.request("inbounds/list",undefined,signal);
    const list=inventoryEnvelope(status.panelVersion).safeParse(data);
    const matches=list.data?.obj.filter(r=>r.id===target.inboundId);
    const row=matches?.[0];
    if (!row || matches?.length!==1 || row.nodeId!==null || (!cleanup && (!row.enable || !row.port)) ||
        (this.variant.protocol==="CSQTT" ? row.protocol!=="csqtt" :
          this.variant.protocol==="VLESS" ? row.protocol!=="vless" || (!cleanup && !this.variant.vlessBase) :
          row.protocol!=="awg" || (!cleanup && !this.awgIds(data,this.variant.protocol==="AWG3.0"?"3":"3.1").includes(row.id)))) throw failure("XUI_TARGET");
    return lucx.owned(await this.request("clients/list",undefined,signal),row.id,client);
  }

  async ensureVless(input: VlessAssignment, key: string, beforeCreate?: () => Promise<void>) {
    const target = { ...input };
    const client = vlessIdentity(target, key);
    const result = { externalResourceId: client.email };
    const inspect = () => this.inspectClient(target, client);
    if (await inspect()) return result;
    if (this.variant.protocol==="CSQTT" && !this.variant.native && await this.checkMember(target.panelGuid,target.inboundId,client.email))
      throw new ApiError("CONFLICT","XUI_CONFLICT",409);
    await beforeCreate?.();
    await this.mutateOnce("clients/add", { client, inboundIds: [target.inboundId] });
    if (!await inspect()) throw failure("XUI_UNCONFIRMED", true);
    return result;
  }

  private async inspectClient(target: VlessAssignment, client: ReturnType<typeof vlessIdentity>) {
    const enabled = await this.readClientState(target, client);
    if (enabled === false) throw new ApiError("CONFLICT", "XUI_CONFLICT", 409);
    return enabled === true;
  }

  private async readClientState(target: VlessAssignment, client: ReturnType<typeof vlessIdentity>, signal?: AbortSignal) {
    if (this.variant.protocol) return (await this.lucxState(target,client,signal))?.enable;
    const status = await this.checkedStatus(signal);
    if (lucx.isRelease(status.panelVersion) || status.panelGuid !== target.panelGuid) throw failure("XUI_PANEL");
    const data = await this.request("inbounds/list", undefined, signal);
    const parsed = clientInventory.safeParse(data);
    if (!parsed.success) throw failure("XUI_RESPONSE");
    return ownedClientEnabled(parsed.data.obj, target.inboundId, client);
  }

  async sealSubscription(input: VlessAssignment, key: string, options: SubscriptionOptions, fetchLink = fetch) {
    const target = { ...input };
    const binding = { ...options };
    const client = vlessIdentity(target, key);
    if (binding.encryptionKey?.toLowerCase() === key) throw new ApiError("INVALID_REQUEST", "XUI_SUB_CONFIG", 400);
    if (this.variant.protocol !== "CSQTT" && !binding.base) {
      throw new ApiError("INVALID_REQUEST", "XUI_SUB_CONFIG", 400);
    }
    if (!await this.inspectClient(target, client)) throw failure("XUI_UNCONFIRMED");
    if (this.variant.protocol) {
      const p=this.variant.protocol;
      if (binding.externalResourceId!==client.email || binding.deviceId!==target.deviceId) throw failure("XUI_CONFLICT");
      const before=await this.lucxState(target,client);
      if (!before?.enable) throw failure("XUI_UNCONFIRMED");
      if (p==="VLESS") {
        if (!this.variant.vlessBase) throw failure("XUI_TARGET");
        const sealed=await fetchAndSeal({...binding,base:this.variant.vlessBase},client,fetchLink);
        if (!(await this.lucxState(target,client))?.enable) throw failure("XUI_UNCONFIRMED",true);
        return sealed;
      }
      const value=p==="CSQTT" ? (this.variant.native
        ? await lucx.nativeLink(()=>this.request(`inbounds/${target.inboundId}/links`),
            ()=>this.request(`clients/links/${client.email}`))
        : await this.checkMember(target.panelGuid,target.inboundId,client.email)) :
        await lucx.awg(fetchLink,binding.base!,client.subId,target.inboundId,before.privateKey,p);
      const after=await this.lucxState(target,client);
      if (!value || !after?.enable || after.privateKey!==before.privateKey) throw failure("XUI_SUB_UNVERIFIED",true);
      return lucx.seal(binding.encryptionKey,binding,p,value);
    }
    const sealed = await fetchAndSeal(binding, client, fetchLink);
    if (!await this.inspectClient(target, client)) throw failure("XUI_UNCONFIRMED");
    return sealed;
  }

  // This is a panel observation, never evidence of session termination or reconnect denial.
  async setVlessState(input: VlessAssignment, key: string, externalId: string,
    action: "suspend" | "resume", signal?: AbortSignal) {
    const target = { ...input };
    const client = vlessIdentity(target, key);
    if (externalId !== client.email || (action !== "suspend" && action !== "resume")) {
      throw new ApiError("CONFLICT", "XUI_CONFLICT", 409);
    }
    const enable = action === "resume";
    const current = await this.readClientState(target, client, signal);
    if (current === undefined) throw failure("XUI_UNCONFIRMED");
    if (current !== enable) {
      await this.mutateOnce(`clients/update/${client.email}?inboundIds=${target.inboundId}`, { enable }, signal);
      if (await this.readClientState(target, client, signal) !== enable) throw failure("XUI_UNCONFIRMED", true);
    }
    return { panelEnabled: enable };
  }

  // Read-only reconciliation. Failures collapse to "unknown"; errors may carry remote details.
  // Member presence is independent of panel state and is never evidence of revocation.
  async observeDevice(input: VlessAssignment, key: string, externalId: string, signal?: AbortSignal): Promise<{
    panel: "enabled" | "disabled" | "missing" | "unknown";
    member: "present" | "absent" | "unknown" | "not_applicable";
  }> {
    const csqtt = this.variant.protocol === "CSQTT";
    const unobserved = { panel: "unknown", member: csqtt ? "unknown" : "not_applicable" } as const;
    try {
      const target = { ...input };
      const client = vlessIdentity(target, key);
      if (externalId !== client.email) return unobserved;
      const enabled = await this.readClientState(target, client, signal);
      const panel = enabled === undefined ? "missing" : enabled ? "enabled" : "disabled";
      if (!csqtt) return { panel, member: "not_applicable" };
      const member = await this.memberPresent(target.panelGuid, target.inboundId, client.email, signal)
        .then(present => present ? "present" as const : "absent" as const, () => "unknown" as const);
      return signal?.aborted ? unobserved : { panel, member };
    } catch {
      return unobserved;
    }
  }

  // Historical remove requests: inspect ownership only, never issue a second delete.
  async nativeClientAbsent(input: VlessAssignment, key: string, externalId: string, signal?: AbortSignal) {
    if (this.variant.protocol !== "CSQTT" || !this.variant.native) return false;
    const client = vlessIdentity(input,key);
    if (client.email !== externalId) return false;
    return await this.lucxState(input,client,signal,true) === undefined;
  }

  // Revocation primitive (ADR-0008): remove the client entirely. Deletion denies
  // reconnect and kills the subscription; readback is the source of truth, so a
  // lost response is resolved by re-reading, never by blind retry.
  async deleteClient(input: VlessAssignment, key: string, externalId: string, signal?: AbortSignal) {
    const target = { ...input };
    const client = vlessIdentity(target, key);
    if (externalId !== client.email) throw new ApiError("CONFLICT", "XUI_CONFLICT", 409);
    const read = async () => this.variant.protocol ? (await this.lucxState(target,client,signal,true))?.enable : this.readClientState(target, client, signal);
    const confirm = async () => {
      if (this.variant.protocol === "CSQTT") {
        const hasCheck = !!(this.variant.memberCheckBase || this.variant.memberCheckKey ||
          this.variant.memberBase || this.variant.autoMember);
        if (!hasCheck) {
          // Panel absence is not CSQTT member absence. Block automatic replacement.
          if (this.variant.native) throw failure("PANEL_REMOVED_UNVERIFIED");
          throw failure("XUI_SUB_UNVERIFIED", true);
        }
        if (await this.memberPresent(target.panelGuid,target.inboundId,client.email)) {
          throw failure("XUI_UNCONFIRMED",true);
        }
      }
      return {removed:true};
    };
    if (await read() === undefined) return confirm(); // already gone — idempotent
    try {
      const response = await this.request(
        "clients/bulkDel",
        JSON.stringify({ emails: [client.email], keepTraffic: false }),
        signal,
      );
      // success:false can still have removed the client from our inbound; readback decides.
      if (!ack.safeParse(response).success && (response as { success?: unknown }).success !== false) {
        throw failure("XUI_RESPONSE");
      }
    } catch (error) {
      if (!(error instanceof ApiError) || error.message !== "XUI_NETWORK") throw error;
    }
    if (await read() !== undefined) throw failure("XUI_UNCONFIRMED", true);
    return confirm();
  }

  async discoverGuid(signal?: AbortSignal) {
    const { panelGuid } = await this.checkedStatus(signal);
    if (!panelGuid || !z.string().uuid().safeParse(panelGuid).success) throw failure("XUI_PANEL");
    return panelGuid;
  }

  async status() {
    const { panelVersion } = await this.checkedStatus();
    return { panelVersion };
  }

  // One optional REST read. Never forward the settings object or contact MCP.
  async diagnostics(signal?: AbortSignal): Promise<{ revocationIsolation?: boolean; mcpEnabled?: boolean }> {
    try {
      const flag = z.union([z.boolean(), z.enum(["true", "false"])])
        .transform(value => value === true || value === "true").optional().catch(undefined);
      const { obj } = z.object({
        success: z.literal(true),
        obj: z.object({ restartXrayOnClientDisable: flag, mcpEnable: flag }),
      }).parse(await this.request("setting/all", "{}", signal));
      return {
        ...(obj.restartXrayOnClientDisable === undefined ? {} : { revocationIsolation: !obj.restartXrayOnClientDisable }),
        ...(obj.mcpEnable === undefined ? {} : { mcpEnabled: obj.mcpEnable }),
      };
    } catch {
      return {};
    }
  }

  private async checkedStatus(signal?: AbortSignal) {
    const parsed = statusEnvelope.safeParse(await this.request("server/status", undefined, signal));
    if (!parsed.success) throw failure("XUI_RESPONSE");
    if (!["3.12.0", "3.13.0"].includes(parsed.data.obj.panelVersion) && !lucx.isRelease(parsed.data.obj.panelVersion)) {
      throw new ApiError("BACKEND_UNSUPPORTED", "XUI_VERSION", 501);
    }
    return parsed.data.obj;
  }
}
