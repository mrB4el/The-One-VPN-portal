BEGIN;
-- Archive instead of delete: assignments, devices, jobs and audit stay intact.
ALTER TABLE public."Backend" ADD COLUMN "retiredAt" TIMESTAMP(3);
ALTER TABLE public."Backend" ADD CONSTRAINT "Backend_retired_disabled" CHECK ("retiredAt" IS NULL OR NOT enabled);

-- -1: refused. Otherwise the number of keys without revocation evidence.
-- Archives only when that number is zero or the caller accepts it.
CREATE FUNCTION public.retire_xui_panel(panel_id integer, expected uuid, accept_unverified boolean) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE unverified integer;
BEGIN
  -- Same order as workers and revocation: User, BackendUser, Backend, SyncJob.
  -- A disabled panel cannot gain assignments, so this set does not grow.
  PERFORM 1 FROM public."User" u WHERE u.id IN (
    SELECT "userId" FROM public."BackendUser" WHERE "backendId" = panel_id
    UNION SELECT "userId" FROM public."SyncJob" WHERE "backendId" = panel_id)
    ORDER BY u.id FOR UPDATE;
  PERFORM 1 FROM public."BackendUser" WHERE "backendId" = panel_id ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public."Backend" b
    WHERE b.id = panel_id AND b.kind = '3xui' AND NOT b.enabled AND b."retiredAt" IS NULL
      AND b."credentialsRef" = 'xui:' || (b."capabilitiesJson"->>'profile')
      AND coalesce(b."capabilitiesJson"->>'editorRevision', b."capabilitiesJson"->>'revision') = expected::text
    FOR UPDATE;
  IF NOT FOUND THEN RETURN -1; END IF;
  PERFORM 1 FROM public."SyncJob" WHERE "backendId" = panel_id FOR UPDATE;
  IF EXISTS (SELECT FROM public."SyncJob" WHERE "backendId" = panel_id AND status = 'RUNNING')
  THEN RETURN -1; END IF;

  SELECT count(*) INTO unverified FROM (
    SELECT d.id FROM public."VpnDevice" d
    WHERE d."backendId" = panel_id
      AND (d."backendResourceId" IS NOT NULL OR d."desiredStatus" <> 'requested' OR EXISTS (
        SELECT FROM public."SyncJob" p WHERE p."backendId" = panel_id AND p."userId" = d."userId"
          AND p.action = 'provision' AND p.attempts > 0))
      AND d."confirmedStatus" IS DISTINCT FROM 'disabled'
      AND NOT EXISTS (
        SELECT FROM public."SyncJob" j JOIN public."BackendUser" a
          ON a."backendId" = panel_id AND a."userId" = d."userId"
        WHERE j."backendId" = panel_id AND j."userId" = d."userId" AND j.action = 'suspend' AND j.status = 'DONE'
          AND j."payloadJson"->>'deviceId' = d.id::text AND j."payloadJson"->>'version' = a.version::text)
    UNION ALL
    -- Legacy assignments confirmed on the panel without any device record.
    SELECT a.id FROM public."BackendUser" a
    WHERE a."backendId" = panel_id AND a."confirmedStatus" = 'enabled' AND NOT EXISTS (
      SELECT FROM public."VpnDevice" d WHERE d."backendId" = panel_id AND d."userId" = a."userId"
        AND (d."backendResourceId" IS NOT NULL OR d."desiredStatus" <> 'requested'))
  ) pending;
  IF unverified > 0 AND NOT coalesce(accept_unverified, false) THEN RETURN unverified; END IF;

  UPDATE public."SyncJob" SET status = 'SUPERSEDED', "completedAt" = now()
    WHERE "backendId" = panel_id AND status = 'PENDING';
  UPDATE public."BackendUser" SET "desiredStatus" = 'disabled', version = version + 1, "updatedAt" = now()
    WHERE "backendId" = panel_id AND "desiredStatus" <> 'disabled';
  UPDATE public."Backend" SET "retiredAt" = now(), "updatedAt" = now(),
    name = name || ' #removed-' || id, "credentialsRef" = 'xui-removed:' || id
    WHERE id = panel_id;
  RETURN unverified;
END;
$$;
REVOKE ALL ON FUNCTION public.retire_xui_panel(integer, uuid, boolean) FROM PUBLIC;
COMMIT;
