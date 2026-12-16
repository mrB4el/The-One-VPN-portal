#!/usr/bin/env bash
# Run from Git Bash with Docker Desktop, WSL and Node 22 (nvm).
set -euo pipefail
cd "$(dirname "$0")/.."
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
[[ $POSTGRES_PASSWORD =~ ^[a-f0-9]{48}$ ]]
id=$(docker run --rm -d --memory=384m --label portal.test=disposable \
  -e POSTGRES_PASSWORD -e POSTGRES_USER=portal_test -e POSTGRES_DB=portal_test \
  -p 127.0.0.1::5432 postgres:16-alpine)
trap 'docker stop -t 3 "$id" >/dev/null' EXIT
for i in {1..30}; do
  if docker exec "$id" pg_isready -q -h 127.0.0.1 -U portal_test; then break; fi
  sleep 1
done
docker exec "$id" pg_isready -h 127.0.0.1 -U portal_test
port=$(docker port "$id" 5432/tcp)
printf 'postgresql://portal_test:%s@%s/portal_test\n' "$POSTGRES_PASSWORD" "$port" |
  wsl.exe -e bash -lc 'IFS= read -r TEST_DATABASE_URL || exit 1
    export TEST_DATABASE_URL
    . ~/.nvm/nvm.sh && nvm use 22 >/dev/null && cd apps/server && pnpm exec vitest run "$@"' bash "$@"
