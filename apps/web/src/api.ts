/**
 * Typed client for the portal API (§17 contract).
 *
 * - The session is an HttpOnly cookie; the browser sends it automatically
 *   with `credentials: "include"` (same-site in dev: localhost:5173 ->
 *   localhost:8080, and the backend CORS default already allows the
 *   frontend origin).
 * - Mutating endpoints require the `x-csrf-token` header; the token is
 *   fetched from GET /api/me and kept in memory only — never persisted.
 * - Error bodies are { error: { code, message, retryable, requestId } }.
 */

export const API_BASE: string = import.meta.env.VITE_API_BASE ?? (import.meta.env.DEV ? "http://localhost:8080" : "");

export class ApiClientError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly httpStatus: number,
    public readonly retryable: boolean,
    public readonly requestId: string,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

const pendingResync = new Map<number, string>();
let csrfToken: string | undefined;

export function setCsrfToken(token: string): void {
  csrfToken = token;
}

export function clearCsrfToken(): void {
  pendingResync.clear();
  csrfToken = undefined;
}

interface ErrorBody {
  error: { code: string; message: string; retryable: boolean; requestId: string };
}

async function parse(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function request(
  path: string,
  init: RequestInit = {},
  withCsrf = false,
): Promise<unknown> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(init.headers as Record<string, string> | undefined),
  };
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (withCsrf && csrfToken !== undefined) headers["x-csrf-token"] = csrfToken;

  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: "include",
    cache: "no-store",
    redirect: "error",
    headers,
  });

  if (res.status === 401) window.dispatchEvent(new Event("portal:expired"));
  const body = await parse(res);
  if (!res.ok) {
    const err = (body as ErrorBody | null)?.error;
    if (err !== undefined) {
      throw new ApiClientError(err.code, err.message, res.status, err.retryable, err.requestId);
    }
    throw new ApiClientError("INTERNAL", `HTTP ${res.status}`, res.status, false, "");
  }
  if (body === null && res.status !== 204) throw new ApiClientError("INTERNAL", "Bad response", res.status, false, "");
  return body;
}

// ---------- /me (§19 user UI) ----------

export interface MeUser {
  id: number;
  displayName: string;
  email: string | null;
  role: string;
  status: string;
}

export interface MeResponse {
  user: MeUser;
  csrfToken: string;
}

export interface AccessResponse {
  allowed: boolean;
  reason: string | null;
  matchedGroup?: string | null;
  status: string;
  enabledByPolicy: boolean;
  lastSeenAt: string | null;
  note: string;
}

export async function getMe(): Promise<MeResponse> {
  return (await request("/api/me")) as MeResponse;
}

export async function getAccess(): Promise<AccessResponse> {
  return (await request("/api/me/access")) as AccessResponse;
}

// ---------- auth ----------

export function loginUrl(provider?: string): string {
  const suffix = provider !== undefined && provider !== "default" ? `?provider=${encodeURIComponent(provider)}` : "";
  return `${API_BASE}/auth/login${suffix}`;
}

export async function logout(): Promise<void> {
  await request("/auth/logout", { method: "POST", redirect: "error" }, true);
  clearCsrfToken();
}

// ---------- admin (§17) ----------

export interface AdminUserRow {
  updatedAt: string;
  id: number;
  displayName: string;
  email: string | null;
  role: string;
  status: string;
  adminBlocked: boolean;
  enabledByPolicy: boolean;
  disabledReason: string | null;
  lastSeenAt: string | null;
  groups: string[];
}

export interface AdminUsersResponse {
  total: number;
  users: AdminUserRow[];
}

export interface BackendUserView {
  backendId: number;
  externalResourceId: string;
  desiredStatus: string;
  confirmedStatus: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
}

export interface DeviceView {
  id: number;
  issued: boolean;
  backendId: number;
  protocol: string;
  policy: string;
  title: string;
  desiredStatus: string;
  confirmedStatus: string | null;
}

export interface JobView {
  id: number;
  action: string;
  status: string;
  attempts: number;
  lastError: string | null;
  createdAt: string;
}

export interface AdminUserDetail {
  manualAdmin: boolean;
  canChangeAdmin: boolean;
  baseRole: string;
  updatedAt: string;
  id: number;
  issuer: string;
  subject: string;
  displayName: string;
  email: string | null;
  role: string;
  status: string;
  adminBlocked: boolean;
  enabledByPolicy: boolean;
  disabledReason: string | null;
  lastSeenAt: string | null;
  groups: string[];
  backendUsers: BackendUserView[];
  devices: DeviceView[];
  recentJobs: JobView[];
}

export interface SyncJobRow {
  retryCandidate: boolean;
  recoveryCheckAt?: string | null;
  maxAttempts: number;
  id: number;
  userId: number;
  backendId: number;
  action: string;
  status: string;
  attempts: number;
  lastError: string | null;
  availableAt: string;
  createdAt: string;
  completedAt: string | null;
}

export interface AuditRow {
  id: number;
  actorType: string;
  actorId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  backendId: number | null;
  actor?: { displayName: string; email: string | null; role: string } | null;
  target?: { displayName: string; email: string | null; role: string } | null;
  success: boolean;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export async function getAdminUsers(limit = 20, offset = 0, filters: Record<string,string> = {}): Promise<AdminUsersResponse> {
  const query = new URLSearchParams({...filters,limit:String(limit),offset:String(offset)});
  return (await request(`/api/admin/users?${query}`)) as AdminUsersResponse;
}

export async function getAdminUser(id: number): Promise<AdminUserDetail> {
  return (await request(`/api/admin/users/${id}`)) as AdminUserDetail;
}

export interface PanelSummary {
  capabilities?: { monitoring?: boolean };
  id: number; name: string; kind: string; enabled: boolean;
  assignments: number; queued: number; issues: number; unverified?: number;
}
export async function getAdminPanels() {
  return (await request("/api/admin/panels")) as { panels: PanelSummary[] };
}

export async function getAdminJobs(status?: string, limit = 50,
  scope: {backendId?:string; userId?:string; before?:number} = {}) {
  const query = new URLSearchParams({limit:String(limit)});
  if (status) query.set(status === "issues" || status === "overdue" ? "view" : "status", status);
  if (scope.backendId) query.set("backendId",scope.backendId);
  if (scope.userId) query.set("userId",scope.userId);
  if (scope.before) query.set("before",String(scope.before));
  return (await request(`/api/admin/jobs?${query}`)) as { jobs: SyncJobRow[]; nextBefore?:number|null };
}

export async function getAdminAudit(limit = 50): Promise<{ events: AuditRow[] }> {
  return (await request(`/api/admin/audit?limit=${limit}`)) as { events: AuditRow[] };
}

export interface ActionResponse {
  userId: number;
  status?: string;
  jobsEnqueued?: number;
  replayed?: boolean;
  note?: string;
}

export async function changeAdminRights(user: AdminUserDetail, grant: boolean) {
  const response = await request(`/api/admin/users/${user.id}/admin-rights`, {
    method: "POST", body: JSON.stringify({grant, expectedUpdatedAt: user.updatedAt}),
  }, true) as {userId:number; role:string; manualAdmin:boolean};
  if (response?.userId !== user.id || response.manualAdmin !== grant ||
      response.role !== (grant ? "ADMIN" : user.baseRole)) throw new Error("Unexpected role response");
  return response;
}

export async function changeHold(row: AdminUserRow, action: "block" | "unblock") {
  const response = await request(`/api/admin/users/${row.id}/${action}`, {
    method: "POST", body: JSON.stringify({ expectedUpdatedAt: row.updatedAt }),
  }, true) as ActionResponse;
  if (response?.userId !== row.id || response.status !== (action === "block" ? "BLOCKED" : "DISABLED") ||
      !Number.isSafeInteger(response.jobsEnqueued) || response.jobsEnqueued! < 0) throw new Error();
  return response;
}

export async function blockUser(id: number): Promise<ActionResponse> {
  return (await request(`/api/admin/users/${id}/block`, { method: "POST" }, true)) as ActionResponse;
}

export async function unblockUser(id: number): Promise<ActionResponse> {
  return (await request(`/api/admin/users/${id}/unblock`, { method: "POST" }, true)) as ActionResponse;
}

export async function publishBranding(revision:number,settings:unknown|null): Promise<{revision:number}>{
 return await request('/api/admin/branding',{method:'POST',body:JSON.stringify({revision,settings})},true) as never;
}

export async function resyncUser(id: number): Promise<ActionResponse> {
  // Canonical lower-case UUID, as required by the backend contract.
  const key = pendingResync.get(id) ?? crypto.randomUUID();
  pendingResync.set(id, key);
  const result = await request(`/api/admin/users/${id}/resync`, {
      method: "POST",
      headers: { "Idempotency-Key": key },
    }, true) as ActionResponse;
  if (
    result?.userId !== id ||
    typeof result.jobsEnqueued !== "number" ||
    !Number.isSafeInteger(result.jobsEnqueued) || result.jobsEnqueued < 0 ||
    (result.replayed !== undefined && typeof result.replayed !== "boolean") ||
    (result.replayed && result.jobsEnqueued !== 0)
  ) throw new Error("Синхронизация не подтверждена");
  if (pendingResync.get(id) === key) pendingResync.delete(id);
  return result;
}
export async function getAdminSummary() {
  return await request('/api/admin/summary') as Record<'total'|'blocked'|'pending'|'failed'|'issues'|'overdue'|'running',number>;
}