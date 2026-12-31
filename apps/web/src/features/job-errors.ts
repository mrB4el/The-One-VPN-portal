// Safe API error codes shown to operators and employees. Never echo raw backend diagnostics.
const safeJobErrors: Record<string, string> = {
  PANEL_AUTH_REQUIRED: "err_PANEL_AUTH_REQUIRED",
  PANEL_OFFLINE: "err_PANEL_OFFLINE",
  REVOKE_PENDING: "err_REVOKE_PENDING",
  PANEL_REMOVED_UNVERIFIED: "err_PANEL_REMOVED_UNVERIFIED",
  FAILED: "err_FAILED",
};

export function safeJobError(code: string | null | undefined): string | undefined {
  return code ? safeJobErrors[code] : undefined;
}
