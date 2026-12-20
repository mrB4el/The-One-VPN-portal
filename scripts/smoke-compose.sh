#!/usr/bin/env bash
# SEC-007 / SEC-009: Docker Compose smoke test.
# - Unique throwaway compose project, repo root as context.
# - Empty --env-file (the repo .env is never read); secrets only via exported vars.
# - Builds and removes only the unique project image.
# - Never prints POSTGRES_PASSWORD.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

PROJECT="sec009-smoke-$(openssl rand -hex 4)"

# Compose accepts --env-file; give it an empty file so nothing is auto-loaded.
ENVFILE="$(mktemp)"
if command -v cygpath >/dev/null; then ENVFILE="$(cygpath -m "$ENVFILE")"; fi
unset OIDC_CLIENT_SECRET OIDC_EXTRA_PROVIDERS COMPOSE_FILE COMPOSE_PROFILES
export COMPOSE_PROJECT_NAME="$PROJECT"

export POSTGRES_PASSWORD="$(openssl rand -hex 16)"
export MIGRATOR_PASSWORD="$(openssl rand -hex 24)"
export RUNTIME_PASSWORD="$(openssl rand -hex 24)"
export POSTGRES_USER=portal
export POSTGRES_DB=portal
export PUBLIC_URL=https://portal.invalid
export OIDC_ISSUER_URL=https://idp.invalid
export OIDC_CLIENT_ID=smoke
export PORT=0   # dynamic host port; container listens on 8080

fail() { printf 'SMOKE FAILED: %s\n' "$1" >&2; exit 1; }

# Remove ONLY this test project's containers/volumes on exit.
cleanup() {
  local rc=$?
  dc down -v --rmi local || rc=1
  rm -f "$ENVFILE"
  exit "$rc"
}
trap cleanup EXIT

dc() { docker compose -f docker-compose.yml -p "$PROJECT" --env-file "$ENVFILE" "$@"; }

wait_http() { # url [tries]
  local url="$1" n="${2:-60}" i
  for ((i=1; i<=n; i++)); do
    curl --noproxy "*" --max-time 4 -fs "$url" >/dev/null && return 0
    sleep 1
  done
  return 1
}

echo "Starting compose project: $PROJECT"
if [[ ${1:-} == --upgrade ]]; then
  # Reproduce the original portal-owned schema in this project's blank volume.
  dc up -d --wait postgres
  dc build api
  DATABASE_URL="postgresql://portal:${POSTGRES_PASSWORD}@postgres:5432/portal" \
    dc run --rm --no-deps -T -e DATABASE_URL api sh -ec '
      mkdir -p /tmp/legacy/migrations
      cp prisma/schema.prisma /tmp/legacy/
      cp -r prisma/migrations/20261216041708_init prisma/migrations/20261216084000_outbox prisma/migrations/migration_lock.toml /tmp/legacy/migrations/
      ../../node_modules/.bin/prisma migrate deploy --schema /tmp/legacy/schema.prisma
    '
  dc exec -T postgres psql -X -v ON_ERROR_STOP=1 -U portal <<'SQL'
INSERT INTO "AuditEvent" ("actorType", action, success) VALUES ('test', 'legacy', true);
INSERT INTO "User" (id,issuer,subject,"externalId","displayName",email,"updatedAt") VALUES
 (301,'https://one.invalid','same','directory-301','Legacy','same@example.invalid',now()),
 (302,'https://two.invalid','same',NULL,'Legacy','same@example.invalid',now());
INSERT INTO "Backend" (id,kind,name,"baseUrl","credentialsRef","updatedAt")
 VALUES (501,'fixture','legacy','https://panel.invalid','fixture',now());
INSERT INTO "BackendUser" ("userId","backendId","externalResourceId","updatedAt") VALUES (301,501,'resource-301',now());
INSERT INTO "VpnDevice" ("userId","backendId",protocol,title,"subscriptionCiphertext","updatedAt")
 VALUES (301,501,'CSQTT','legacy','opaque-fixture-301',now());
SQL
fi
dc up --build -d --wait --wait-timeout 120

CID="$(dc ps -q api)"
# Docker Desktop may allocate a different ephemeral host port on restart.
refresh_address() {
  local addr
  addr="$(dc port api 8080)"
  addr="${addr%$'\r'}"
  [[ "$addr" =~ ^127\.0\.0\.1:[0-9]+$ ]] || fail "unexpected API binding"
  BASE="http://$addr"
  echo "api address: $BASE"
}
refresh_address

# 1) /healthz must report ok
BODY="$(curl --noproxy "*" --max-time 5 -fsS "${BASE}/healthz")"
printf '%s' "$BODY" | grep -Eqi '"status"[[:space:]]*:[[:space:]]*"ok"|status[^a-z]{0,8}ok' \
  || fail "healthz did not report ok (body: ${BODY})"

echo "healthz: ok"
for endpoint in providers branding; do
  curl --noproxy '*' --max-time 5 -fsS "${BASE}/api/${endpoint}" >/dev/null || fail "runtime cannot read ${endpoint}"
done
# 2) /api/me must be 401 unauthenticated
CODE="$(curl --noproxy '*' --max-time 5 -sS -w '%{http_code}' "${BASE}/api/me" | tail -c 3)"
[ "$CODE" = 401 ] || fail "expected 401 from /api/me, got ${CODE}"

echo "anonymous /api/me: $CODE"
# 3) api container must not run as root
RUN_USER="$(dc exec -T api sh -c 'id -u' 2>/dev/null || true)"
if [ -z "$RUN_USER" ]; then
  RUN_USER="$(docker inspect -f '{{.Config.User}}' "$CID")"
fi
if [ -z "$RUN_USER" ] || [ "$RUN_USER" = 0 ] || [ "$RUN_USER" = root ]; then
  fail "api container runs as root (user: '${RUN_USER}')"
fi
echo "api runs as uid ${RUN_USER} (non-root)"
dc exec -T api sh -ec 'test ! -e .env && test ! -e /app/.env && test ! -d /app/node_modules/vitest && test -z "${POSTGRES_PASSWORD:-}${MIGRATOR_PASSWORD:-}${PGPASSWORD:-}"'

# 4) All Prisma migrations applied
TOTAL="$(dc exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc 'SELECT COUNT(*) FROM _prisma_migrations;')"
DONE="$(dc exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc 'SELECT COUNT(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL;')"
MIGRATIONS=(apps/server/prisma/migrations/*/migration.sql)
[ "$TOTAL" -eq "${#MIGRATIONS[@]}" ] || fail "unexpected migration count: $TOTAL"
[ "$TOTAL" -eq "$DONE" ] || fail "unfinished migrations: $((TOTAL - DONE)) of $TOTAL"
echo "migrations: ${DONE}/${TOTAL} finished"

# Reconcile twice; prove the migrator can alter legacy objects and that new
# objects receive defaults even without reapplying postgres-grants.sql.
dc run --rm --no-deps -T db-init >/dev/null
dc run --rm --no-deps -T migrate
dc exec -T postgres psql -X -v ON_ERROR_STOP=1 -U portal <<'SQL'
BEGIN;
SET LOCAL ROLE portal_migrator;
ALTER TABLE "User" ADD COLUMN smoke_future_field text;
ALTER TYPE "UserStatus" ADD VALUE 'SMOKE';
CREATE TABLE smoke_future_table (id serial PRIMARY KEY);
SET LOCAL ROLE portal_runtime;
DO $$ BEGIN
  IF has_table_privilege(current_user,'smoke_future_table','SELECT,INSERT') OR
     has_sequence_privilege(current_user,'smoke_future_table_id_seq','USAGE') THEN
    RAISE EXCEPTION 'New objects must be private by default';
  END IF;
END $$;
ROLLBACK;
SQL
echo 'repeat deploy, legacy DDL and default privileges: ok'

# Exercise the exact credentials injected into the API, not a local trust socket.
dc exec -T api node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
const db = new PrismaClient();
const [role] = await db.$queryRaw`SELECT current_user AS name, rolsuper, rolcreatedb, rolcreaterole,
  rolreplication, rolbypassrls, has_schema_privilege('public','CREATE') AS ddl,
  has_database_privilege(current_database(),'TEMP') AS temp,
  pg_has_role('portal','MEMBER') AS bootstrap FROM pg_roles WHERE rolname=current_user`;
assert.equal(role.name, 'portal_runtime');
const pref = {registration:'smoke',revision:crypto.randomUUID(),label:'Office',paused:false};
await db.sessionPolicy.update({where:{id:1},data:{revision:{increment:1},limitSeconds:900}});
assert.equal((await db.sessionPolicy.findUniqueOrThrow({where:{id:1}})).limitSeconds,900);
await db.sessionPolicy.update({where:{id:1},data:{revision:{increment:1},limitSeconds:null}});
console.log('runtime session policy: ok');
await db.providerPreference.upsert({where:{registration:pref.registration},create:pref,
  update:{revision:pref.revision,label:pref.label,paused:pref.paused}});
await db.providerPreference.update({where:{registration:'smoke'},data:{paused:true}});
assert.equal((await db.providerPreference.findUniqueOrThrow({where:{registration:'smoke'}})).paused,true);
await db.portalBrand.update({where:{id:1},data:{revision:{increment:1},settings:{productName:'Demo',organizationName:'',supportUrl:'',instructionsUrl:'',light:'#006e61',dark:'#69ddc2',setupNotes:{ru:'',en:''}}}});
console.log('runtime IdP preferences and branding: ok');
for (const [key,value] of Object.entries(role)) if (key !== 'name') assert.equal(value,false,key);
const [owner] = await db.$queryRaw`SELECT rolname, rolsuper, rolcreatedb, rolcreaterole,
  pg_has_role(rolname,'MEMBER') AS member FROM pg_roles WHERE oid =
  (SELECT relowner FROM pg_class WHERE oid='public."User"'::regclass)`;
assert.deepEqual(owner,{rolname:'portal_migrator',rolsuper:false,rolcreatedb:false,rolcreaterole:false,member:false});
const {storeFlow,consumeFlow} = await import('./dist/auth/flow.js');
const {findOrCreateUser} = await import('./dist/services/identity.js');
const {createSession,destroySession} = await import('./dist/services/session.js');
const binding = {oidcIssuerUrl:'https://idp.invalid',oidcClientId:'smoke',publicUrl:'https://portal.invalid'};
const flow = {state:'test',nonce:'test',codeVerifier:'test',redirectUri:'https://portal.invalid/auth/callback'};
const handle = await storeFlow(db,binding,flow);
assert.deepEqual(await consumeFlow(db,binding,handle),flow);
assert.equal(await consumeFlow(db,binding,handle),null);
const {userId} = await findOrCreateUser(db,{issuer:binding.oidcIssuerUrl,subject:'1',displayName:'test',
  groups:['staff'],groupsComplete:true,active:true},{allowedGroups:['staff'],roleMap:{},revision:'smoke'});
const again = await findOrCreateUser(db,{issuer:binding.oidcIssuerUrl,subject:'1',displayName:'test',
  externalId:'smoke-directory',groups:['staff'],groupsComplete:true,active:true},
  {allowedGroups:['staff'],roleMap:{},revision:'smoke'});
assert.equal(again.userId,userId);
assert.equal((await db.externalIdentity.findFirstOrThrow({where:{userId}})).directoryObjectId,'smoke-directory');
const session = await createSession(db,userId,600,{revision:'smoke',created:true,matchedGroup:'staff'});
await destroySession(db,session.id);
const {changeLink} = await import('./dist/services/link.js');
const {sessionHash} = await import('./dist/auth/flow.js');
const {observeIdentity: mark} = await import('./dist/services/directory-status.js');
await mark(db,{issuer:binding.oidcIssuerUrl,subject:'1'},'ACTIVE',new Date(),900);
const issuer = 'https://secondary.invalid';
const dirs = {ttl:900,clients:new Map([[issuer,{lookup:async ()=>'ACTIVE'}]])};
for (const stage of ['confirm','unlink']) {
  const s = await createSession(db,userId,600);
  await changeLink(db,dirs,{stage,issuer,started:Date.now(),owner:userId,sessionHash:sessionHash(s.id),
    provider:'office',subject:'secondary',objectId:'42'},s.id,binding.oidcIssuerUrl,'smoke');
  assert.equal(await db.session.count({where:{userId}}),0);
}
assert.ok((await db.externalIdentity.findFirstOrThrow({where:{issuer}})).detachedAt);
console.log('runtime link and unlink: ok');
await assert.rejects(db.$executeRaw`UPDATE "AuthFlow" SET state='test'`, e => e.meta?.code === '42501');
const {observeIdentity} = await import('./dist/services/directory-status.js');
await observeIdentity(db,{issuer:binding.oidcIssuerUrl,subject:'1'},'DISABLED',new Date(),900);
assert.equal((await db.user.findUniqueOrThrow({where:{id:userId}})).enabledByPolicy,false);
console.log('runtime directory veto, flow, identity, login audit and session: ok');
await db.user.updateMany({data:{displayName:'updated'}});
await db.backendUser.updateMany({data:{desiredStatus:'disabled',version:1}});
await db.auditEvent.create({data:{actorType:'test', action:'smoke',success:true}});
for (const sql of ['UPDATE "AuditEvent" SET success=false','DELETE FROM "AuditEvent"',
  'UPDATE "ExternalIdentity" SET "userId"=1', 'DELETE FROM "ExternalIdentity"',
  'UPDATE "ExternalIdentity" SET subject=subject',
  'DELETE FROM "SessionPolicy"','UPDATE "SessionPolicy" SET id=id',
  'DELETE FROM "ProviderPreference"','UPDATE "ProviderPreference" SET registration=registration',
  'DELETE FROM "PortalBrand"','UPDATE "PortalBrand" SET id=id',
  'TRUNCATE "AuditEvent"','DELETE FROM "Backend"','DELETE FROM _prisma_migrations',
  'UPDATE "BackendUser" SET "externalResourceId"=NULL',
  `SELECT nextval('"Backend_id_seq"')`, 'CREATE TABLE denied(id int)']) {
  await assert.rejects(db.$executeRawUnsafe(sql), error => error.meta?.code === '42501', sql);
}
await db.$disconnect();
JS
if [[ ${1:-} == --upgrade ]]; then
  [[ $(dc exec -T postgres psql -U portal -Atc "SELECT count(*) FROM \"AuditEvent\" WHERE action='legacy'") == 1 ]] || fail 'legacy row missing'
  dc exec -T postgres psql -X -v ON_ERROR_STOP=1 -U portal <<'SQL'
DO $$ BEGIN
 IF (SELECT count(*) FROM "ExternalIdentity" WHERE subject='same') <> 2 OR NOT EXISTS (
   SELECT FROM "ExternalIdentity" e JOIN "BackendUser" b USING ("userId")
   JOIN "VpnDevice" d USING ("userId","backendId") WHERE e."userId"=301 AND e.issuer='https://one.invalid'
   AND e."directoryObjectId"='directory-301' AND b."externalResourceId"='resource-301'
   AND d."subscriptionCiphertext"='opaque-fixture-301' AND d."backendId"=501
 ) OR NOT EXISTS (SELECT FROM "ExternalIdentity" WHERE "userId"=302 AND issuer='https://two.invalid' AND "directoryObjectId" IS NULL)
 THEN RAISE EXCEPTION 'Legacy identity or subscription mismatch'; END IF;
END $$;
SQL
  echo 'legacy audit, identities, assignment and subscription preserved'
fi
echo 'runtime identity, DML and permission denials: ok'

# 5) Restart api, health must come back
dc restart api
refresh_address
wait_http "${BASE}/healthz" 30 || fail "api unhealthy after restart"
CODE="$(curl --noproxy '*' --max-time 5 -sS -w '%{http_code}' "${BASE}/api/me" | tail -c 3)"
[ "$CODE" = 401 ] || fail "expected 401 from /api/me after restart, got ${CODE}"
AFTER="$(dc exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc 'SELECT COUNT(*) FROM _prisma_migrations;')"
[ "$TOTAL" = "$AFTER" ] || fail "migration count changed on restart"
dc run --rm --no-deps -T migrate ../../node_modules/.bin/prisma migrate status
echo "api healthy after restart; migrations unchanged"

echo "SMOKE OK"
