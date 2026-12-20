#!/usr/bin/env bash
# Git Bash + Docker Desktop + WSL. Never target a configured DB or IdP.
set -euo pipefail
cd "$(dirname "$0")/.."
wsl.exe -e bash -lc '. ~/.nvm/nvm.sh && nvm use 22 >/dev/null && VITE_API_BASE="" pnpm -r build'
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
[[ $POSTGRES_PASSWORD =~ ^[a-f0-9]{48}$ ]]
id=$(docker run --rm -d --memory=384m --label portal.demo=disposable \
  -e POSTGRES_PASSWORD -e POSTGRES_USER=portal_test -e POSTGRES_DB=portal_test \
  -p 127.0.0.1::5432 postgres:16-alpine)
trap 'docker stop -t 3 "$id" >/dev/null' EXIT
for i in {1..30}; do
  if docker exec "$id" pg_isready -q -h 127.0.0.1 -U portal_test; then break; fi
  sleep 1
done
port=$(docker port "$id" 5432/tcp)
[[ $port =~ ^127\.0\.0\.1:[0-9]{4,5}$ ]]
for migration in apps/server/prisma/migrations/*/migration.sql; do
  docker exec -i "$id" psql -q -v ON_ERROR_STOP=1 -U portal_test < "$migration"
done
printf 'postgresql://portal_test:%s@%s/portal_test\n' "$POSTGRES_PASSWORD" "$port" |
  wsl.exe -e bash -lc 'IFS= read -r LAB_DB || exit 1
    export LAB_DB
    . ~/.nvm/nvm.sh && nvm use 22 >/dev/null && cd apps/server && exec node test/demo.mjs'
