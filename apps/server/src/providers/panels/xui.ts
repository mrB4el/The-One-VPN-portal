import { fetchAndSeal, type SubscriptionOptions } from "./xui-subscription.js";
import { vlessIdentity, type VlessAssignment } from "./xui-identity.js";
import { z } from "zod";
import { ApiError } from "../../errors.js";

type MutationPath = "clients/add" | `clients/update/${string}` | "clients/bulkDel" | "setting/all";

const statusEnvelope = z.object({
  success: z.literal(true),
  obj: z.object({ panelGuid: z.string().optional(), panelVersion: z.string().regex(/^\d+\.\d+\.\d+$/) }),
});

// Explicit projection: raw settings, remarks and clientStats may contain secrets.
const inbound = z.object({
  id: z.number().int().safe().positive(),
  nodeId: z.number().int().safe().positive().nullable().default(null),
  enable: z.boolean(),
  protocol: z.enum([
    "vmess", "vless", "trojan", "shadowsocks", "wireguard", "hysteria", "http",
    "mixed", "tunnel", "tun", "mtproto", "amneziawg", "tuic", "masque",
  ]),
  port: z.number().int().min(0).max(65535),
}).strip();
const ack = z.object({ success: z.literal(true) });
const clientInventory = ack.extend({ obj: z.array(inbound.extend({
  settings: z.object({ clients: z.array(z.object({
    email: z.string(), id: z.string().optional(), subId: z.string().optional(), enable: z.boolean(),
  })) }),
})) });
const inventoryEnvelope = z.object({ success: z.literal(true), obj: z.array(inbound) });
export type XuiInbound = z.infer<typeof inbound>;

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
  constructor(base: string, token: string, private readonly send = fetch) {
    const url = XuiClient.validateBase(base);
    if (!/^[A-Za-z0-9_-]{1,256}$/.test(token)) throw failure("XUI_CONFIG");
    this.#base = url.href.replace(/\/+$/, "") + "/panel/api/";
    this.#token = token;
  }

  private async request(path: "server/status" | "inbounds/list", body?: never, signal?: AbortSignal): Promise<unknown>;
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
      const data = await readJson(response, path === "inbounds/list" || path === "setting/all" ? 1024 * 1024 : 64 * 1024);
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
    const projection = inbound.extend({
      up: bytes, down: bytes, clientStats: z.array(stats).nullable().catch(null),
    });
    const list = ack.extend({ obj: z.array(projection) }).safeParse(await this.request("inbounds/list"));
    if (!list.success) throw failure("XUI_RESPONSE");
    const matches = list.data.obj.filter(row => row.id === inboundId);
    const row = matches[0];
    if (matches.length !== 1 || !row || row.nodeId !== null || row.protocol !== "vless") throw failure("XUI_TARGET");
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
    const parsed = inventoryEnvelope.safeParse(await this.request("inbounds/list"));
    if (!parsed.success) throw failure("XUI_RESPONSE");
    const rows = parsed.data.obj;
    if (new Set(rows.map(row => row.id)).size !== rows.length) throw failure("XUI_RESPONSE");
    return { version: status.panelVersion, rows };
  }

  async ensureVless(input: VlessAssignment, key: string) {
    const target = { ...input };
    const client = vlessIdentity(target, key);
    const result = { externalResourceId: client.email };
    const inspect = () => this.inspectClient(target, client);
    if (await inspect()) return result;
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
    const status = await this.checkedStatus(signal);
    if (status.panelGuid !== target.panelGuid) throw failure("XUI_PANEL");
    const data = await this.request("inbounds/list", undefined, signal);
    const parsed = clientInventory.safeParse(data);
    if (!parsed.success) throw failure("XUI_RESPONSE");
    return ownedClientEnabled(parsed.data.obj, target.inboundId, client);
  }

  async sealSubscription(input: VlessAssignment, key: string, options: SubscriptionOptions, fetchLink = fetch) {
    const target = { ...input };
    const binding = { ...options };
    const client = vlessIdentity(target, key);
    if (!await this.inspectClient(target, client)) throw failure("XUI_UNCONFIRMED");
    if (binding.encryptionKey?.toLowerCase() === key) throw new ApiError("INVALID_REQUEST", "XUI_SUB_CONFIG", 400);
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

  // Revocation primitive (ADR-0008): remove the client entirely. Deletion denies
  // reconnect and kills the subscription; readback is the source of truth, so a
  // lost response is resolved by re-reading, never by blind retry.
  async deleteClient(input: VlessAssignment, key: string, externalId: string, signal?: AbortSignal) {
    const target = { ...input };
    const client = vlessIdentity(target, key);
    if (externalId !== client.email) throw new ApiError("CONFLICT", "XUI_CONFLICT", 409);
    const read = () => this.readClientState(target, client, signal);
    if (await read() === undefined) return { removed: true }; // already gone — idempotent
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
    return { removed: true };
  }

  async status() {
    const { panelVersion } = await this.checkedStatus();
    return { panelVersion };
  }

  // Best-effort read of the panel's revocation isolation knob. `true` means the
  // panel applies client removal without a global core restart (isolated denial);
  // `false` means removal schedules a restart that briefly drops every client.
  // `undefined` means the token cannot read settings (node-sync scope) or the
  // panel did not report the field. Never throws: connectivity is validated by
  // the primary probe, not this secondary diagnostic.
  async revocationIsolation(signal?: AbortSignal): Promise<boolean | undefined> {
    try {
      const data = await this.request("setting/all", "{}", signal);
      const parsed = z.object({
        success: z.literal(true),
        obj: z.object({
          restartXrayOnClientDisable: z.union([z.boolean(), z.enum(["true", "false"])]).optional(),
        }).passthrough(),
      }).safeParse(data);
      const value = parsed.success ? parsed.data.obj.restartXrayOnClientDisable : undefined;
      if (value === undefined) return undefined;
      return !(value === true || value === "true");
    } catch {
      return undefined;
    }
  }

  private async checkedStatus(signal?: AbortSignal) {
    const parsed = statusEnvelope.safeParse(await this.request("server/status", undefined, signal));
    if (!parsed.success) throw failure("XUI_RESPONSE");
    if (parsed.data.obj.panelVersion !== "3.12.0") {
      throw new ApiError("BACKEND_UNSUPPORTED", "XUI_VERSION", 501);
    }
    return parsed.data.obj;
  }
}
