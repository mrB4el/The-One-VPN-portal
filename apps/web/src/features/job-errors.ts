// Safe API error codes shown to operators and employees. Never echo raw backend diagnostics.
const safeJobErrors: Record<string, string> = {
  PANEL_AUTH_REQUIRED: "err_PANEL_AUTH_REQUIRED",
  PANEL_OFFLINE: "err_PANEL_OFFLINE",
  REVOKE_PENDING: "err_REVOKE_PENDING",
  PANEL_REMOVED_UNVERIFIED: "err_PANEL_REMOVED_UNVERIFIED",
  BACKEND_UNSUPPORTED: "err_BACKEND_UNSUPPORTED",
  FAILED: "err_FAILED",
};

export function safeJobError(code: string | null | undefined): string | undefined {
  return code && Object.prototype.hasOwnProperty.call(safeJobErrors, code) ? safeJobErrors[code] : undefined;
}
