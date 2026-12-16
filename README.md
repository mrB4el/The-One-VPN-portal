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
# and set PUBLIC_URL, OIDC_ISSUER_URL and OIDC_CLIENT_ID in the shell.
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
# Configure PUBLIC_URL, OIDC and access policy. Read docs/security-hardening.md before upgrade.
docker compose config --quiet
docker compose up -d --build --wait
curl -fsS http://127.0.0.1:8080/healthz
# Independent smoke test with disposable DB and placeholder IdP:
bash scripts/smoke-compose.sh
```

Configuration reference: [docs/environment.md](docs/environment.md).
Queue migration and required `Idempotency-Key` for resync: [docs/outbox.md](docs/outbox.md).

## Architecture and roadmap

[Updated specification and acceptance criteria (RU)](docs/specification.md) · [Provider architecture](docs/adr/0003-provider-architecture.md) · [Web](docs/adr/0004-frontend-architecture.md) · [Themes and branding](docs/adr/0005-theming-and-branding.md) · [Localization](docs/adr/0006-localization.md)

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