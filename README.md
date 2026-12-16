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
cp .env.example .env        # fill in OIDC + DATABASE_URL
docker compose up -d postgres   # or use any PostgreSQL 16
pnpm db:migrate                 # apply repo migrations
pnpm --filter server dev        # http://localhost:8080/healthz
pnpm --filter server test:unit  # no database needed
# Full suite from Windows Git Bash (Docker Desktop + WSL/nvm):
bash scripts/test-wsl.sh
```

## Deployment

```bash
docker compose up -d --build   # api + postgres, migrations applied on start
```

Configuration reference: [docs/environment.md](docs/environment.md).
Queue migration and required `Idempotency-Key` for resync: [docs/outbox.md](docs/outbox.md).

## Architecture and roadmap

[Updated specification and acceptance criteria (RU)](docs/specification.md) · [Provider architecture](docs/adr/0003-provider-architecture.md) · [Web](docs/adr/0004-frontend-architecture.md) · [Themes and branding](docs/adr/0005-theming-and-branding.md) · [Localization](docs/adr/0006-localization.md)

Implementation order is defined in the updated specification. Original phase labels below are retained for reference.

- [ ] Before further integrations — isolate tests and address review findings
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