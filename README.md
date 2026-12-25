# The-One-VPN-portal

> The one portal to login them all, one portal to authenticate them, one portal
> to account them all and in the enterprise control them.

Self-service **VPN Control Plane** for multiple VPN panels. Employees sign in
via OIDC (Authentik / Entra ID). The portal centralizes access policies and audit.

Planned adapters: **swgPanel** (CSQTT), **3X-UI (3xui)** and panels derived
from 3X-UI. Each integration will handle personal subscriptions and revocation
through its panel API. The data plane stays with the panels. See the
[adapter design and compatibility requirements](docs/adr/0002-panel-adapters.md).

## Stack

TypeScript · Node.js 22 · Fastify 5 · PostgreSQL 16 · Prisma 6 · pnpm 9 ·
Vitest · Docker Compose. Rationale and alternatives:
[docs/adr/0001-stack.md](docs/adr/0001-stack.md).

## Quickstart (development)

```bash
pnpm install
pnpm --filter server db:generate
# For standalone development, export DATABASE_URL for a dedicated local PostgreSQL 16
# and set PUBLIC_URL. Set BOOTSTRAP_ADMIN_PASSWORD for first local admin login.
pnpm db:migrate
pnpm --filter server dev        # http://localhost:8080/healthz
pnpm --filter server test:unit  # no database needed
# Full suite from Windows Git Bash (Docker Desktop + WSL/nvm):
bash scripts/test-wsl.sh
```

## Deployment

```bash
# First run only: copy .env.example to .env if it does not exist.
# Set distinct POSTGRES_PASSWORD, MIGRATOR_PASSWORD, RUNTIME_PASSWORD.
# Configure PUBLIC_URL and bootstrap admin or OIDC. Read docs/coolify.md and docs/security-hardening.md before upgrade.
docker compose config --quiet
docker compose up -d --build --wait
curl -fsS http://127.0.0.1:8080/healthz
# Independent smoke test with disposable DB and placeholder IdP:
bash scripts/smoke-compose.sh
```

Configuration reference: [docs/environment.md](docs/environment.md).
Queue migration and required `Idempotency-Key` for resync: [docs/outbox.md](docs/outbox.md).
Coolify: a pull-based compose (no build) is in
[`docker-compose.coolify.yml`](docker-compose.coolify.yml). Route the domain to `web:8080`; see [setup and migration](docs/coolify.md).

## CI and container image

GitHub Actions (`.github/workflows/ci.yml`) runs typecheck, server unit tests, web
tests and the server integration suite against a disposable PostgreSQL on every
push and pull request. On push to `main`, `develop` or a `v*` tag it builds the
server, web and db-init images and publishes them to GitHub Container Registry after the stack smoke test:

```text
ghcr.io/mrb4el/the-one-vpn-portal:latest       # main
ghcr.io/mrb4el/the-one-vpn-portal:<branch|version|sha>
ghcr.io/mrb4el/the-one-vpn-portal-web:<branch|version|sha>
ghcr.io/mrb4el/the-one-vpn-portal-db-init:<branch|version|sha>
```

For Coolify 1.0.2+, db-init includes the role bootstrap SQL. The server image
contains the grants, API, migration tools and worker. The separate
web image serves the SPA and proxies API and OIDC requests. To run a published tag instead of `docker compose up -d
--build`, set `image: ghcr.io/mrb4el/the-one-vpn-portal:<tag>` on the `api` and
`migrate` services (they share one build). Publishing requires no secret — the
workflow authenticates to GHCR with the built-in `GITHUB_TOKEN` and
`packages: write` permission.

This repository uses Git's **SHA-256 object format** (commit OIDs are 64 hex
characters). The CI workflow sets `GIT_DEFAULT_HASH: sha256` so
`actions/checkout` initializes the workspace with the matching format; local
clones need git 2.29+ and work out of the box. Release history:
[CHANGELOG.md](CHANGELOG.md).

## Architecture and roadmap

[Updated specification and acceptance criteria (RU)](docs/specification.md) · [Provider architecture](docs/adr/0003-provider-architecture.md) · [Panel modules](docs/adr/0009-panel-modules.md) · [Web](docs/adr/0004-frontend-architecture.md) · [Themes and branding](docs/adr/0005-theming-and-branding.md) · [Localization](docs/adr/0006-localization.md)

Implementation order is defined in the updated specification. Original phase labels below are retained for reference.

- [x] Isolate tests and address foundation review findings — [REVIEW-002](docs/development/reviews/REVIEW-002.md)
- [ ] Identity — multiple OIDC providers, directory adapters and verified account linking

- [x] Phase 0 — discovery, stack ADR
- [x] Phase 1 — foundation: schema/migrations, OIDC login/logout, sessions,
      RBAC, audit log, health checks, security baseline
- [ ] Phase 2 — provisioning core: adapter interface, job queue worker,
      retry policy, idempotency
- [ ] Phase 3 — panel integrations: swgPanel (CSQTT), then 3X-UI and verified derivatives
- [ ] Phase 4 — lifecycle: SCIM/polling, group mapping, reconciliation
- [ ] Phase 5 — independent web client, layouts, themes, branding and RU/EN localization
- [ ] Phase 6 — hardening, backup/restore, deployment docs

## Portal administrators

Apply `20261225110000_manual_admin` before starting the updated API. In Admin → Users → Details, an ADMIN can grant or revoke local portal administrator rights for another account. Confirm the target by issuer and subject. Both actions end the target’s portal sessions and are audited. Sign in again with the primary provider. This does not change VPN panel permissions or terminate tunnels.

Only eligible users and operators can be promoted. The grant survives eligible sign-ins; revocation restores the latest IdP role. If the IdP grants ADMIN itself, it takes over and the manual grant is removed. Manage that role at the IdP. The bootstrap administrator cannot be changed here. Portal administrators remain subject to login policy and existing restrictions on employee-only VPN operations.

## Bulk resync (Operator / Admin)

In Users, select rows on one page, review the names and IDs, then confirm. Results are per user, not atomic. A queued job is not proof of VPN access. Only enabled, existing assignments are targeted. Retry unconfirmed requests before reloading or signing out: keys are held in memory only. After an interruption check Jobs and Audit before starting a new request. Users marked “Not sent” need a new selection.

For batch holds select employees with the same manual block state. Check individual results; unblocking requires a new sign-in, not automatic VPN resume. See [C2 queue and retry rules](docs/outbox.md) for administrator retries.

## C2 browser acceptance (Windows)

Start a fresh local demo as below. After `DEMO READY`, **before logging in**, use a second Git Bash terminal at the repo root: `PYTHONUTF8=1 uv run --with playwright python scripts/smoke-c2.py` (Microsoft Edge required). Set `C2_SCREENSHOTS` to an optional output directory. The script requires exactly one disposable demo PostgreSQL container and an empty user table. It adds a second employee and an exhausted resync fixture to that sandbox only. It tests the built UI against the local API, not a live VPN panel. Stop the demo with Ctrl+C and restart before a repeat run.

## Local UI demo (Git Bash + WSL)

With Docker Desktop, WSL Node 22 via nvm, pnpm dependencies and the Prisma client installed, run `bash scripts/demo-wsl.sh` in the repository root. Open http://127.0.0.1:5188/auth/login after `DEMO READY`. Choose employee or administrator. The script builds the workspace, starts a new disposable PostgreSQL container on loopback and uses test-only identity and panel providers. No real tunnel or VPN credentials. No separate IdP required.

This is a local sandbox: any local user can select ADMIN. Do not proxy or expose the port. Stop with Ctrl+C; the process also exits after four hours. The shell removes the temporary database on normal exit. If forcibly interrupted, check `docker ps --filter label=portal.demo=disposable`. [Branding editor](docs/web-branding.md).
