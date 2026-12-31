-- Run as the owner after every deploy, including no-op legacy upgrades.
BEGIN;
REVOKE ALL ON TABLE public._prisma_migrations, public."AuditEvent", public."Backend",
  public."BackendUser", public."VpnDevice" FROM PUBLIC, portal_runtime;
REVOKE ALL ON public."SessionPolicy" FROM PUBLIC, portal_runtime;
GRANT SELECT, UPDATE (revision, "limitSeconds") ON public."SessionPolicy" TO portal_runtime;
REVOKE ALL ON public."PortalBrand", public."ProviderPreference" FROM PUBLIC, portal_runtime;
GRANT SELECT, UPDATE (revision, settings) ON public."PortalBrand" TO portal_runtime;
GRANT SELECT, INSERT, UPDATE (revision, label, paused) ON public."ProviderPreference" TO portal_runtime;
REVOKE ALL ON public."ExternalIdentity" FROM PUBLIC, portal_runtime;
GRANT SELECT, INSERT, UPDATE ("detachedAt", "directoryObjectId", "directoryStatus", "lastAttemptAt", "checkedAt", "validUntil") ON public."ExternalIdentity" TO portal_runtime;
GRANT SELECT ON public."Backend", public."VpnDevice" TO portal_runtime;
GRANT SELECT, UPDATE ("desiredStatus", version, "updatedAt") ON public."BackendUser" TO portal_runtime;
GRANT SELECT, INSERT ON public."AuditEvent", public."Group", public."ResyncReceipt" TO portal_runtime;
GRANT SELECT, INSERT, UPDATE ON public."User", public."SyncJob" TO portal_runtime;
GRANT SELECT, INSERT, DELETE ON public."Session", public."UserGroup" TO portal_runtime;
REVOKE ALL ON public."AuthFlow" FROM PUBLIC, portal_runtime;
GRANT SELECT, INSERT, DELETE ON public."AuthFlow" TO portal_runtime;
GRANT USAGE ON SEQUENCE public."User_id_seq", public."Group_id_seq",
  public."SyncJob_id_seq", public."AuditEvent_id_seq" TO portal_runtime;
REVOKE ALL ON SEQUENCE public."Backend_id_seq", public."BackendUser_id_seq",
  public."VpnDevice_id_seq" FROM portal_runtime;
REVOKE EXECUTE ON FUNCTION public.remove_unused_xui(integer, uuid) FROM PUBLIC, portal_runtime;
REVOKE EXECUTE ON FUNCTION public.retire_xui_panel(integer, uuid, boolean) FROM PUBLIC, portal_runtime;
REVOKE ALL ON public."XuiToken" FROM PUBLIC, portal_runtime;
REVOKE ALL ON public."PortalSetup" FROM PUBLIC, portal_runtime;
GRANT SELECT, UPDATE ("passwordHash", revision, settings, secret) ON public."PortalSetup" TO portal_runtime;
COMMIT;
