// Shared by API and standalone workers; no credentials or runtime initialization.
export const manifest = {
  kind: "3xui",
  suspension: { scope: "device", assignmentRefusal: "XUI_REVOCATION_UNVERIFIED" },
} as const;
