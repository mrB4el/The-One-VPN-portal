# The-One-VPN-portal

> The one portal to login them all, one portal to authenticate them, one portal
> to account them all and in the enterprise control them.

Self-service **VPN Control Plane**: OIDC login (Authentik / Entra ID), personal
cabinet, CSQTT subscription issuance through `swgPanel` backend adapters,
centralized admission policies, automatic revocation on IdP deactivation,
audit log and reconciliation. The control plane never touches backend admin
secrets or the data plane.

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
pnpm test                       # unit + integration tests (needs Postgres)
```

## Deployment

```bash
docker compose up -d --build   # api + postgres, migrations applied on start
```

Configuration reference: [docs/environment.md](docs/environment.md).

## Roadmap

Phases per the technical specification:

- [x] Phase 0 — discovery, stack ADR
- [x] Phase 1 — foundation: schema/migrations, OIDC login/logout, sessions,
      RBAC, audit log, health checks, security baseline
- [ ] Phase 2 — provisioning core: adapter interface, job queue worker,
      retry policy, idempotency
- [ ] Phase 3 — swgPanel service API + CSQTT adapter
- [ ] Phase 4 — lifecycle: SCIM/polling, group mapping, reconciliation
- [ ] Phase 5 — UI (`/me`, admin dashboard)
- [ ] Phase 6 — hardening, backup/restore, deployment docs