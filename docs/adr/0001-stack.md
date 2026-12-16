# ADR-0001: Stack and deployment for The-One-VPN-portal

Date: 2026-12-16 · Status: Accepted

## Context

The repository was empty (README, LICENSE, Rust-template `.gitignore`). The
technical specification (§7) requires an ADR before implementation and
recommends: TypeScript, Node.js + Fastify, React/Preact, PostgreSQL,
Prisma/Drizzle, repo migrations, PostgreSQL-backed job queue, Docker Compose,
structured logging, Vitest.

## Decision

| Area | Choice | Why |
|---|---|---|
| Language | TypeScript 5.x (strict), Node.js 22 LTS | Spec recommendation; typed adapter contracts (§9) |
| API framework | Fastify 5 | Fast, TS-first, plugin ecosystem covers cookie/CORS/rate-limit/helmet |
| ORM / DB | Prisma 6 + PostgreSQL 16 | Established migration workflow; spec mandates PostgreSQL |
| Package manager | pnpm 9 workspaces (`apps/server`, later `apps/web`) | Strict, fast; workspace ready for the Phase 5 frontend |
| OIDC RP | openid-client | Battle-tested Authorization Code + PKCE + JWKS validation (§11) |
| Tests | Vitest + a dev Postgres container | Unit tests for pure logic; integration tests against real Postgres |
| Logging | pino with secret redaction paths | Structured, OTel-ready (§21); subscription URLs never logged |
| Deployment | Docker Compose (postgres + api) | Spec recommendation; migrations via `prisma migrate deploy` |
| Sessions | Server-side sessions in PostgreSQL (not JWT) | Instant revocation (§13.3) and simple CSRF story |

## Alternatives considered

- **Drizzle ORM** — lighter, but Prisma's migration tooling is more mature for
  an enterprise control plane. Revisit only if Prisma becomes a bottleneck.
- **Express / NestJS** — Fastify wins on throughput and plugin fit.
- **SQLite** — rejected: spec mandates PostgreSQL.
- **JWT sessions** — rejected: revocation requires a deny-list anyway;
  server-side sessions are simpler and safer here.

## Consequences

- IDs are `int autoincrement` (Prisma-friendly, no DB extensions); session
  ids are random UUIDs.
- Migrations are committed SQL under `apps/server/prisma/migrations`, applied
  with `prisma migrate deploy` (idempotent, safe for Compose start-up).
- Secrets live only in environment / external secret store — never in Git,
  never in logs (redaction in logger and audit metadata).
- `pnpm` uses `node-linker=hoisted` (`.npmrc`) so the repo works on Windows
  mounts (F:) where symlink-based layouts are unreliable.