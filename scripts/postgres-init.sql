-- Reconcile both new and legacy dedicated portal databases, not just initdb.
\getenv migrator_password MIGRATOR_PASSWORD
\getenv runtime_password RUNTIME_PASSWORD
BEGIN;
DO $$
BEGIN
  IF current_user IN ('portal_runtime','portal_migrator') OR EXISTS (
    SELECT FROM pg_auth_members WHERE member IN (
      SELECT oid FROM pg_roles WHERE rolname IN ('portal_runtime','portal_migrator')
    )
  ) THEN
    RAISE EXCEPTION 'Expected dedicated, independent portal roles';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'portal_migrator') THEN
    CREATE ROLE portal_migrator;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'portal_runtime') THEN
    CREATE ROLE portal_runtime;
  END IF;
END $$;
ALTER ROLE portal_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT PASSWORD :'migrator_password';
ALTER ROLE portal_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT PASSWORD :'runtime_password';

SELECT current_database() AS db \gset
REVOKE ALL ON DATABASE :"db" FROM PUBLIC, portal_migrator, portal_runtime;
GRANT CONNECT ON DATABASE :"db" TO portal_migrator, portal_runtime;
REVOKE ALL ON SCHEMA public FROM PUBLIC, portal_runtime;
GRANT USAGE, CREATE ON SCHEMA public TO portal_migrator;
GRANT USAGE ON SCHEMA public TO portal_runtime;

-- Never REASSIGN OWNED BY the cluster bootstrap user. Serial sequences follow
-- their table; Prisma also needs ownership of enum types and migration history.
SELECT format('ALTER TABLE public.%I OWNER TO portal_migrator', tablename)
FROM pg_tables WHERE schemaname = 'public' AND tableowner = current_user
  AND tablename IN ('User','Session','Group','UserGroup','Backend','BackendUser',
    'VpnDevice','ResyncReceipt','SyncJob','AuditEvent','AuthFlow','ExternalIdentity','PortalBrand','ProviderPreference','SessionPolicy','PortalSetup','XuiToken','_prisma_migrations')
\gexec
SELECT format('ALTER TYPE public.%I OWNER TO portal_migrator', typname)
FROM pg_type WHERE typnamespace = 'public'::regnamespace AND typtype = 'e'
  AND typowner = current_user::regrole AND typname IN ('Role','UserStatus','JobStatus','DirectoryStatus')
\gexec

ALTER DEFAULT PRIVILEGES FOR ROLE portal_migrator IN SCHEMA public
  REVOKE ALL ON TABLES FROM portal_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE portal_migrator IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM portal_runtime;
COMMIT;
