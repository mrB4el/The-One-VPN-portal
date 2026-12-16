# PostgreSQL roles (SEC-009)

Use a dedicated PostgreSQL 16 Compose cluster and `public` schema. The role names are cluster-wide; do not run this setup on a shared cluster or reuse existing roles from other applications. PostgreSQL is not published to the host.

| Service | Login | Responsibility |
| --- | --- | --- |
| `postgres`, `db-init` | `POSTGRES_USER` (default `portal`) | Bootstrap superuser. Owns the database, provisions logins and transfers legacy objects. |
| `migrate` | `portal_migrator` | Owns Prisma tables, sequences and enums. Can create in `public`, not create databases or roles. Runs `prisma migrate deploy` then applies grants. |
| `api` | `portal_runtime` | Connect and schema usage, application DML only. No schema creation, temporary tables, migration history or privileged role membership. |

`db-init` and `migrate` are one-shot services. Exit code 0 is normal. Compose waits for both before starting the API. Restarting just the API does not run migrations. The API image entry point only starts Node; a standalone deployment needs a separate migration step.

## First start and upgrade

1. For an existing installation, take and verify a backup, stop the old API and any writers, and **keep the same Compose project, volume, `POSTGRES_USER`, `POSTGRES_DB` and `POSTGRES_PASSWORD`**. Do not run `down -v`. Changing the bootstrap password in Compose does not change it in an initialized cluster.
2. For a fresh install, use `.env.example` as a template. Set the bootstrap password and required application settings. For both install paths, set `MIGRATOR_PASSWORD` and `RUNTIME_PASSWORD`. Generate each secret separately with `openssl rand -hex 24`. The two role passwords must be alphanumeric and all three must differ. Use a URL-safe database name. Keep secrets outside Git; restrict Docker access because container environment variables and rendered Compose configuration expose credentials.
3. Run `docker compose up --build -d --wait` from the repository root. Check `docker compose ps -a` and `docker compose run --rm --no-deps migrate ../../node_modules/.bin/prisma migrate status`. If a job fails, inspect `docker compose logs db-init migrate` privately, resolve the error and rerun `up`. Do not bypass the jobs to start the API. Restore the backup if a schema change must be rolled back.

Unlike an initdb-only hook, `scripts/postgres-init.sql` runs on populated volumes. It transfers known bootstrap-owned portal tables (including `_prisma_migrations`), their serial sequences and Prisma enum types without reassigning the database or unrelated cluster objects. It revokes public database and schema privileges. Repeating the job resets the two application passwords from the configured values. To rotate them, stop writers, change the relevant secret and repeat the deployment; recreate clients using the old password.

## Migration policy

Use `portal_migrator` for deployment, not `migrate dev` (which may require a shadow database). New tables and sequences are private by default. Maintain explicit grants in `scripts/postgres-grants.sql` for both fresh and upgraded databases. Existing `User` grants cover new fields. `AuthFlow` allows SELECT, INSERT and DELETE, not UPDATE. The grant step requires migration `20261216110000_external_identity`. `ExternalIdentity` allows SELECT, INSERT and UPDATE of `directoryObjectId`, `directoryStatus`, `lastAttemptAt`, `checkedAt`, `validUntil`, `detachedAt` only (through migration `20261216123000_identity_link`). Ownership, issuer and subject cannot be rewritten by runtime. See [migration notes](external-identity.md).

`AuditEvent` allows SELECT and INSERT only. Runtime cannot update, delete or truncate audit rows, or delete a `Backend` to trigger the audit foreign key's `SET NULL`. This is not tamper-proof storage against the owner or superuser. `BackendUser` updates are limited to suspension state, version and timestamp. Use separate privileged fixtures for tests that truncate tables or seed backends; do not grant the API those capabilities.

## Disposable verification

Run `bash scripts/smoke-compose.sh` and `bash scripts/smoke-compose.sh --upgrade` with Docker Compose available. Each uses an empty environment file, random credentials, a unique project, a dynamic port and a disposable volume. Upgrade mode first deploys the original two Prisma migrations as `portal` and inserts a legacy audit row. Both tests repeat initialization and migration, check new table and sequence defaults in a rolled-back transaction, exercise Prisma using API credentials, require SQLSTATE `42501` for forbidden operations, and verify health, anonymous 401 and restart behavior.
