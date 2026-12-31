-- Optional managed 3X-UI extension. Apply after the baseline grants on each deploy.
BEGIN;
GRANT EXECUTE ON FUNCTION public.remove_unused_xui(integer, uuid) TO portal_runtime;
GRANT EXECUTE ON FUNCTION public.retire_xui_panel(integer, uuid, boolean) TO portal_runtime;
GRANT SELECT, INSERT, UPDATE (revision, secret) ON public."XuiToken" TO portal_runtime;
GRANT USAGE ON SEQUENCE public."Backend_id_seq", public."BackendUser_id_seq",
  public."VpnDevice_id_seq" TO portal_runtime;
GRANT INSERT (kind, name, enabled, "baseUrl", "credentialsRef", "capabilitiesJson", "createdAt", "updatedAt"),
  UPDATE (name, enabled, "baseUrl", "credentialsRef", "capabilitiesJson", "updatedAt")
  ON public."Backend" TO portal_runtime;
GRANT INSERT ("userId", "backendId", version, "desiredStatus", "createdAt", "updatedAt"),
  UPDATE ("confirmedStatus", "lastSyncedAt", "lastError")
  ON public."BackendUser" TO portal_runtime;
GRANT INSERT ("userId", "backendId", title, protocol, policy, "desiredStatus", "createdAt", "updatedAt"),
  UPDATE ("backendResourceId", policy, "desiredStatus", "confirmedStatus", "subscriptionCiphertext", "updatedAt"),
  DELETE ON public."VpnDevice" TO portal_runtime;
COMMIT;
