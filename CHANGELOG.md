# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Device key rotation in the account UI (delete + re-issue with a fresh UUID;
  the backend mechanism already exists).

## [1.0.0] - 2026-12-20

### Added

**Foundation**
- Fastify 5 + Prisma 6 + PostgreSQL 16 backend in a pnpm workspace
  (`apps/server`, `apps/web`).
- OIDC login/logout with multiple providers, session management, CSRF
  protection, and RBAC roles (ADMIN / OPERATOR / USER).
- Audit log, health checks, and the security baseline (hardening guide,
  dedicated PostgreSQL roles).

**Provisioning core**
- Outbox job queue with `provision`, `suspend`, `resume`, and `resync` actions,
  lease-based workers, retry policy, and idempotency keys.
- Administrator bulk resync and bulk block/unblock with per-user results.

**Identity and directory**
- Multiple OIDC providers, directory adapters with polling and status,
  external-identity linking, and a linked-identity status model.

**Panel adapters**
- swgPanel (CSQTT) adapter.
- 3X-UI adapter with a per-device client lifecycle (ADR-0008): issue
  (`runXuiProvision`), revoke by deletion (`runXuiRemoval`), and sealed
  subscriptions (`v2.` ciphertext) with a reveal endpoint.

**Web client**
- Independent React SPA: RU/EN localization, themes, and branding (logo and
  favicon editor).
- Administrator workspace: Users, Groups, IdP providers, security/session
  policy, and 3X-UI panels.
- Employee account: device reservation, device list, key reveal (QR + copy),
  and per-OS setup guides.

**CI/CD**
- GitHub Actions workflow: typecheck, server unit + web + integration tests
  (against a disposable PostgreSQL), and server image build and publish to
  GitHub Container Registry (`ghcr.io/mrb4el/the-one-vpn-portal`).

### Notes
- The repository uses Git's SHA-256 object format. CI sets
  `GIT_DEFAULT_HASH: sha256` so `actions/checkout` can resolve 64-hex commit
  OIDs.
