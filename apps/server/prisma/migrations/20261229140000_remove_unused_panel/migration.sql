BEGIN;
-- Keep DELETE on Backend out of the runtime role. Lock before checking cascade targets.
CREATE FUNCTION public.remove_unused_xui(panel_id integer, expected uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM 1 FROM public."Backend" b
    WHERE b.id = panel_id AND b.kind = '3xui' AND NOT b.enabled
      AND b."credentialsRef" = 'xui:' || (b."capabilitiesJson"->>'profile')
      AND coalesce(b."capabilitiesJson"->>'editorRevision', b."capabilitiesJson"->>'revision') = expected::text
    FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF EXISTS (SELECT FROM public."BackendUser" WHERE "backendId" = panel_id)
    OR EXISTS (SELECT FROM public."VpnDevice" WHERE "backendId" = panel_id)
    OR EXISTS (SELECT FROM public."SyncJob" WHERE "backendId" = panel_id)
  THEN RETURN false; END IF;
  DELETE FROM public."Backend" WHERE id = panel_id;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.remove_unused_xui(integer, uuid) FROM PUBLIC;
COMMIT;
