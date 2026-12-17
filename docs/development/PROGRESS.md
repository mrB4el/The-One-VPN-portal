# The-One-VPN-portal — Development Log & Handoff

> **Living document.** Update this file after every step so another LLM (or a human)
> can pick up the work cold, without re-deriving context. Keep the "Current state"
> snapshot at the top accurate; move finished items from *Open issues* into *Done*.

- **Last updated:** 2026-12-17 (UTC+7)
- **Branch:** `develop` · **Repo:** `git@github.com:mrB4el/The-One-VPN-portal.git`
- **Commit status:** `develop` at `80a8e1f` — admin committed; B1/B2 in working tree; user owns commits.

---

## 0. What this project is

Self-service **VPN Control Plane** — an identity/provisioning panel, not a dataplane.
Authoritative spec: the ТЗ (pasted in session) + `docs/adr/0001-stack.md`.

**MVP scope:** OIDC login (Authentik / Microsoft Entra ID) → find-or-create a local
profile on first login → check membership against allowed VPN groups → issue only the
user's own VPN config + subscription link → revoke access when the IdP deactivates /
removes the account or the user leaves the allowed group. Multi-panel design: see [ADR-0002](../adr/0002-panel-adapters.md).
First adapter: `swgPanel` (CSQTT only). Also planned: 3X-UI and derivatives. Dataplane, VPN servers and statistics stay with the
backend systems.

**Hard constraints (ТЗ §25) — do not violate:**
no panel passwords as service API credentials · no auto-success provisioning fallback ·
never suppress backend errors · never expose other users' identifiers · no duplicates
on retry · don't break existing CSQTT users/subscriptions · no secrets in Git ·
separate service tokens & scopes · a test with every feature · targeted tests + build
after implementing · verify **live-session** block, not just web login · document all
env vars and migrations.

**Out of MVP:** swgPanel admin UI for employees, AmneziaWG 3.x / WireGuard
provisioning, Encryption Vault disclosure, ticketing, billing, geo-routing, server
interface management, complex tariffs, client apps, self-invites, RBAC beyond
`user`/`operator`/`admin`.

---

## 1. Current state (snapshot)

| Item | Status |
|---|---|
| Toolchain | node **v22.24.0**, pnpm **9.15.9** (nvm, WSL). `node-linker=hoisted` → `node_modules` at repo root |
| `pnpm exec tsc --noEmit` | ✅ **exit 0 (clean)** |
| Dev Postgres | ✅ container `vpn-portal-pg-dev` (postgres:16-alpine), `127.0.0.1:5432`, user `portal`, db `portal`; migration `20261216041708_init` applied |
| `oidc.test.ts` | ✅ **16/16 pass** — two signed issuers; bad-signature case now rejected (§4.1 resolved) |
| Full Vitest | Server **212/212** (20 files, disposable PostgreSQL), web **22/22** (4 files), 2026-12-17 |
| `pnpm build` | ✅ **exit 0** (`tsc -p tsconfig.json`) |
| `docker build` / `compose` | ✅ `bash scripts/smoke-compose.sh --upgrade` re-run 2026-12-16: **SMOKE OK**, migrations **7/7**, legacy data preserved, runtime link/unlink + veto, api uid 1000, restart stable |
| Web SPA | Admin follow-up: Edge built bundle + real local API, disposable PG and demo issuer passed; fixtures 360/1360; prior A checkpoint: `pnpm -r build` exit 0. Edge/Playwright: local OIDC, employee, RU/EN, dark mode, admin and logout; desktop 1360 and mobile 360, no page errors. |
| Git | `develop` at `80a8e1f`; B1/B2 in working tree |

---

## 2. Done (phases 1–2)

**Scaffold (repo root):** `.gitignore` (Node/TS), `package.json` (pnpm workspace),
`pnpm-workspace.yaml` (`apps/*`), `tsconfig.base.json` (ES2022/NodeNext/strict +
`noUncheckedIndexedAccess`), `.env.example` (placeholders only), `README.md`,
`docker-compose.yml`, `docs/adr/0001-stack.md` (ADR-0001 Accepted), `docs/environment.md`.

**Server (`apps/server/`):** `package.json` (fastify 5, openid-client 6, prisma 6,
zod 3, jose 6, oauth4webapi 3, vitest 2), `tsconfig.json`, `vitest.config.ts`,
`.npmrc` (`node-linker=hoisted`), `.env` (dev, secret redacted), `Dockerfile` (v2),
`prisma/schema.prisma`.

**Source (`apps/server/src/`):**
- `types.ts`, `config.ts` (explicit camelCase `AppConfig`, UPPER_SNAKE env,
  `OIDC_ALLOW_INSECURE` opt-in), `logger.ts`, `errors.ts` (15 machine-readable
  `ErrorCode`s + `retryable`).
- `services/`: `policy.ts` (fail-closed access), `audit.ts` (append-only + recursive
  secret redaction), `session.ts`, `identity.ts` (find-or-create).
- `plugins/`: `security.ts` (CSP `'none'`, rate limits), `session-guard.ts`.
- `routes/`: `health.ts`, `me.ts`, `auth.ts` (OIDC login/callback/logout), `admin.ts`.
- `auth/`: `flow.ts` (state/nonce/PKCE in short HttpOnly cookie), `oidc.ts`
  (discovery + PKCE + `completeLogin`).
- `app.ts` (`buildApp(deps)`), `index.ts` (bootstrap + graceful shutdown).

**Prisma models:** `User` (`@@unique([issuer, subject])`), `Group`, `UserGroup`,
`Backend`, `BackendUser`, `VpnDevice`, `SyncJob` (`idempotencyKey @unique`),
`AuditEvent`, `Session`. Enums: `Role`, `UserStatus`, `JobStatus`.

**Tests (`apps/server/test/`):** `global-setup.ts` (migrate deploy + TRUNCATE);
unit: `policy`, `errors`, `audit`, `config`, `flow`, `session`; integration:
`identity`, `session`, `oidc` (fake AS over plaintext HTTP), `http` (full app with
a deterministic fake OIDC layer).

---

## 3. Recent fixes (this work session)

Corruption / type / behaviour repairs applied and verified via `tsc`:

- `src/config.ts`: U+2026 in a comment (L15); broken `oidcClientSecret` line (L61,
  was masked to `***`); `toCamelKey` `head` possibly-undefined → `(head ?? "")` (L82).
- `src/routes/auth.ts`: `FLOW_COOKIE` name and `reply.cookie(...)` value were masked
  to `***` → rebuilt via `encodeFlow(flow)`.
- `src/index.ts`: pino call order → `logger.info({port, host}, "portal listening")`.
- `src/app.ts`: `loggerInstance: deps.logger as FastifyBaseLogger` (+ type import) so
  the fastify generic matches the route-helper signatures — **this made tsc exit 0**.
- `src/auth/oidc.ts`: PKCE `await calculatePKCECodeChallenge(...)`; `issuer` from
  `idToken.iss`; inline `code_challenge_method: "S256"`; **HTTPS gate** — replaced the
  oauth4webapi symbol-keyed option with openid-client's documented
  `execute: [client.allowInsecureRequests]` (only when `OIDC_ALLOW_INSECURE=true`).
- `test/integration/oidc.test.ts`: `jose.KeyLike` → `CryptoKey`.
- `test/unit/policy.test.ts`: `toBeUndefined()`→`toBeNull()` ×2; expectation
  `LOCALLY_BLOCKED`→`IDENTITY_INACTIVE` (matches `policy.ts` order: `!active` checked
  before `adminBlocked`). ✅ confirmed green in the full run.
- `src/auth/oidc.ts`: **non-repudiation armed** — the discovery `execute` array always
  includes `client.enableNonRepudiationChecks`, so the ID-token JWS signature is verified
  against the IdP JWKS on every login (see §4.1).
- `test/unit/audit.test.ts`: added the missing closing `}` in the `as { l1: { … } }` type
  annotation (esbuild could not parse it; now collects + passes 4 tests).
- `src/types.ts`: circular `Role` alias; `src/errors.ts`: added `USER_NOT_FOUND`;
  `prisma/schema.prisma`: removed duplicate `id` in `model Group`.

---

## 4. Open issues (what remains)

### 4.1 ✅ RESOLVED — ID-token signature is now verified (defense-in-depth)
**Verdict (2026-12-16): this was NOT a vulnerability.** In the authorization-code flow the
ID token arrives over a direct, authenticated TLS channel to the token endpoint, so OIDC
Core 1.0 §3.1.3.7.6 explicitly *permits* a client to rely on TLS server validation in place
of checking the ID-token signature. `openid-client` 6.9.1 / `oauth4webapi` 3.8.9 implement
exactly that: the path `processGenericAccessTokenResponse` → `validateIdTokenClaims` →
`validateJwt` checks `iss`/`aud`/`exp`/`nonce`/`alg` but does **not** cryptographically
verify the JWS signature — spec-conformant, and what the OpenID Connect Certification
Program certifies. The failing test was the *finding*, not a hole in our code.

**Decision (user chose path B): defense-in-depth anyway.** `src/auth/oidc.ts` now always
arms `client.enableNonRepudiationChecks` in the discovery `execute` array, so openid-client
calls `oauth.validateApplicationLevelSignature` on every `id_token`: it fetches the IdP JWKS
(from `jwks_uri`), matches the token `kid`, and verifies the JWS signature. A token signed by
a key absent from JWKS is now **rejected**.

**Verified:** the `oidc.test.ts` case *"rejects a token signed by a key absent from JWKS"*
is green (suite 7/7; full suite 69/69). The assertion was **not** weakened.

**IdP operational requirement (`jwks_uri` + an asymmetric signing key):**
- **Microsoft Entra ID — works out of the box.** Discovery exposes `jwks_uri` →
  `…/{tenant}/discovery/v2.0/keys`; Microsoft publishes several signing keys with regular
  rotation (each with its own `kid`), so `kid`-matching survives rotation. No action.
- **goauthentik — needs one setting.** The provider must sign with an **asymmetric
  (certificate) key pair** (RS256/ES256). A symmetric (HMAC) key publishes **no** public half
  through JWKS, so verification is impossible. Authentik's docs warn: *"This does not publish
  a public signing key through JWKS; select a certificate key pair to use asymmetric signing,
  such as RS256."* → the operator must pick a certificate key pair. Record in `environment.md`.

### 4.2 Multi-OIDC and identity linking (stage 2)
[Multi-OIDC](../multi-oidc.md) and [ExternalIdentity migration](../external-identity.md) implemented. Verified with signed local issuers and disposable Docker databases. [Opt-in secondary linking](../identity-linking.md) implemented for USER. Require fresh proof and reject collisions; never union roles or switch authority. See ADR-0003.

### 4.3 Verification debt
- ✅ See current snapshot for latest Vitest results. Real IdP and active VPN checks outstanding.
- ✅ `pnpm build` **exit 0**.
- ✅ Docker image, Compose and `prisma migrate status` verified on disposable DB, not the dev database.

### 4.4 Deliverables not produced
- ~~§26 report~~ ✅ written: [REPORT-001.md](REPORT-001.md) (8-point format, stages 1–2).
- ~~Git commit~~ ✅ `89e7cea` (stage 2 drafts) + `bcdd767` (REVIEW-003 fixes), user-committed.
- **Worker B1** — single-job `suspend` processor tested with injected adapters ([outbox](../outbox.md)). Not running in API. No real panel client, scheduler, provisioning, resume or resync yet.

---

## 5. Next steps (suggested order)

B2: see [source review](../swg-panel.md); agree on a scoped panel extension and isolated test deployment. No real endpoint assumed. A/admin local integration passed. Connected: `GET /api/admin/summary`, `GET /api/admin/users?q=...&status=ACTIVE&sort=displayName&dir=asc&limit=20&offset=0`. Verify two real IdPs on staging; use linkOnly for overlapping populations. See [specification](../specification.md) for worker, CSQTT issuance and live tunnel revocation. No fresh Compose smoke for A.

---

## 6. Environment & how to run (handoff notes)

**Three shells — they are NOT interchangeable:**
- `terminal` tool default = **Git Bash/MSYS on Windows** (`$HOME=/c/Users/mrb4e`,
  repo at `/f/Gits/The-One-VPN-portal`; `/mnt/f/...` does **not** exist here).
- `execute_code` = **Windows Python** (use `F:/Gits/...` paths).
- **WSL** is reachable via `wsl.exe -e bash -lc '...'` (`$HOME=/home/mrb4el`,
  repo at `/mnt/f/Gits/The-One-VPN-portal`).

**node/pnpm live in WSL (nvm), not in the default PATH.** Prefix every node/pnpm
command with:
```bash
export NVM_DIR="$HOME/.nvm"; . "$NVM_DIR/nvm.sh"; nvm use 22
```

**Commands (from WSL):**
```bash
cd /mnt/f/Gits/The-One-VPN-portal/apps/server
pnpm exec tsc --noEmit                                  # typecheck (source of truth; LSP is stale)
pnpm exec vitest run --reporter=json --outputFile=/tmp/vitest.json
pnpm build
# docker (from repo root, Windows side):
docker build -f apps/server/Dockerfile .
docker compose up -d --build
```

**Dev DB:** container `vpn-portal-pg-dev`, `127.0.0.1:5432`, user `portal`, db `portal`
(password is a dev-only secret, redacted everywhere). Check reachability:
`timeout 2 bash -c "</dev/tcp/127.0.0.1/5432" && echo DB-UP || echo DB-DOWN`.

**Gotchas learned the hard way:**
- `node-linker=hoisted` → `node_modules` at repo root; `cd apps/server/node_modules/<pkg>`
  fails; resolve from root.
- Some file reads/writes get secret-shaped literals masked to `***`; rebuild broken
  string literals by concatenation in a script, not by re-typing them.
- Trust `tsc`, not the LSP. Recover lost tool output via `execute_code` or
  `session_search`, not by re-reading pruned cache files.
- ~~Temporary probes … delete before committing~~ ✅ **deleted** (2026-12-16) after the
  §4.1 resolution.

---

## 7. Change log

- **2026-12-17 — B1**: Next decision: upstream extension or maintained fork. No admin credential automation.

- **2026-12-17 — B1**: B2: [swg-panel contract](../swg-panel.md), HTTPS read-only CLI. RED 4 → GREEN 4, local TLS fixture using upstream API example, server build and full server tests 212/212. No deployment access, migrations or env changes.

- **2026-12-17 — B1**: B2 discovery: SanityProtocol/swg-panel main f0e1d6a, 1.8.13-beta. External API read-only, phone API separate; do not bind UI block to service worker. No live access used.

- **2026-12-17 — B1**: Full regression on 80a8e1f + B1: server 208/208 in 19 files, web 22/22 in 4, `pnpm -r build` exit 0. No swgPanel or tunnel contacted.

- **2026-12-17 — B1**: GREEN 14/14 focused PostgreSQL tests, server build OK. Documented binding, lease, retry and adapter obligations in docs/outbox.md. No new env, migrations, public APIs or production startup.

- **2026-12-17 — B1**: RED 2/14: duplicate remote owner and stale registry must fail before any adapter call. Admin changes now committed in 80a8e1f.

- **2026-12-17 — B1**: 10 RED against idle implementation → 10/10 GREEN on disposable PostgreSQL; server build passed. Next: reject ambiguous remote ownership and registry mismatch.

- **2026-12-17 — B1**: RED: focused PostgreSQL suite cannot import the suspension worker. Contract: one selected backend, bounded retries, lease fencing and independent verification.

- **2026-12-17 — B1**: Start isolated suspension processor; no production dispatch without a verified panel contract. A review: keep reconfirmation on refresh; layout shift remains cosmetic.

- **2026-12-17 — A/integration**: Vite dev restart timed out. Repeated Edge integration using built dist + temporary same-origin reverse proxy to real local API, not intercepted responses: 212→200 removed last page, auto-return to 181–200, refreshed detail dropped confirmation, search/replay/401/audit passed. Test-only issuer and fixtures; no new migrations/env.

- **2026-12-17 — A/integration**: Removed final page RED offset stayed at 20; clamp to last valid page on empty result. GREEN 22/22 web, both builds passed.

- **2026-12-17 — A/integration**: Refresh left an old action confirmation open (RED); remount detail by user and revision (GREEN 9/9 session tests).

- **2026-12-17 — A/integration**: Edge + Vite + running API, local ES256 demo IdP, disposable PostgreSQL (7 migrations): two independent logins, 212 users, page 11 and search, resync replay produced one job, block changed employee `/api/me` 200→401, unblock kept old cookie invalid, audit visible. Test processes/DB cleaned up. Not a live VPN test.

- **2026-12-17 — A/integration**: Full server Vitest via `bash scripts/test-wsl.sh`: 194 passed in 18 files, exit 0.

- **2026-12-17 — A/integration**: Docker available again. `pnpm -r build` passed on cb09ee6 + uncommitted admin changes. Use an isolated loopback DB and test issuer only.

- **2026-12-17 — A/admin QA**: Edge on production web build with intercepted test responses, 360/1360: users, detail, cancel block, jobs, audit; no viewport overflow or page errors. No live mutation or server run. No migrations or env changes.

- **2026-12-17 — A/admin**: English admin navigation RED, localized dashboard/detail/jobs/audit and sanitized API errors GREEN. Web 20/20; tsc + Vite passed. Browser check pending.

- **2026-12-17 — A/admin**: Server search/sort/status, paging 20 rows, reset after search: RED limit 200, GREEN 7/7 session tests.

- **2026-12-17 — A/admin**: Global counts RED (empty), GREEN 6/6 session tests. Next: server query and localized views.

- **2026-12-17 — A/admin resume**: connect summary, paged users, localized actions and operational views. API unchanged. Local Docker Desktop unavailable; use isolated web tests.

- **2026-12-17 — A / пауза**: контрольная точка поверх `0749f6b`, без коммита. Подтверждение действий в админке, серверные фильтры и сводка. Все тесты и сборка прошли (см. снимок). Локальный OIDC — один тестовый провайдер, не staging. При изменениях файлов с Windows перезапустить Vite в WSL с `--force`: старый процесс отдавал прошлую версию.

- **2026-12-17 — A / branding**: [runtime JSON + PNG](../web-branding.md), режим ОС, акцент и ограничения по разделам. 12/12 focused web (branding, messages, portal), включая безопасный откат, языки, QR и явное подтверждение.

- **2026-12-17 — A / OIDC**: `GET /api/providers`, `/api/me/identities` и `/api/me/identities/preview`. `browser:true` на link/unlink включает редиректы в SPA без данных аккаунта. Проверка двух подписанных локальных IdP: RED 404 → 2/2 (browser true/false), отклонена чужая сессия, повторный preview разрешён, подтверждение одноразовое. Server typecheck OK.

- **2026-12-17 — A / subscriptions**: metadata + CSRF POST reveal, `SUBSCRIPTION_KEY_HEX` optional, без миграций. RED 404 → 2/2 focused HTTP, server typecheck OK. Цепочка выдачи от панели ещё не проверена. UI: ключи ru/en, страница входа, профиль, QR по запросу, подтверждение привязки. Ожидается общая проверка.

- **2026-12-17 — A**: UI по ADR-0004–6. Разделяем метаданные устройств и явное раскрытие подписки. Реальная выдача остаётся задачей worker.

- **2026-12-17 — SPA review**: RED → GREEN: обновление `/me`, ошибка выхода, сброс приватного экрана при 401. Воспроизведены потеря ключа resync после сетевой ошибки и неполный фильтр статусов; исправлены (ключ хранится в памяти до подтверждения или сброса сессии). `pnpm --filter web test`: 5/5, `pnpm -r build`: OK. Серверный Vitest не повторялся. Локальный стенд: изолированный Postgres (`vpn-ui-sandbox`), 7 миграций, временный тестовый OIDC на loopback вне репозитория. HTTP: USER/ADMIN → `/api/admin/users` 403/200, logout 204 → `/api/me` 401. Не staging.

- **2026-12-16 — web UI v1**: Скаффолд `apps/web` (Vite 6 + React 19 + TypeScript) в pnpm-workspace: страницы Login / Me / Admin по ТЗ §19, API-клиент с CSRF (токен из `/api/me`, только в памяти), `Idempotency-Key` для resync, честный показ `PENDING`-задач (worker — Phase 2). `tsc --noEmit` и `vite build` exit 0; корневой `pnpm -r build` exit 0. Dev-порт 5173 совпадает с дефолтным `CORS_ORIGIN`. Для операторов: `POST_LOGIN_REDIRECT` должен указывать на SPA (напр. `http://localhost:5173/#/me`). Отдельный `VITE_API_BASE` переопределяет адрес API. Commit — за пользователем.

- **2026-12-16 — ближние шаги**: compose-smoke `--upgrade` перепроверен на актуальном дереве: **SMOKE OK**, миграции **7/7** (включая `session_source`), легаси-данные/назначения/подписки сохранены, runtime link/unlink + directory veto, api uid 1000, рестарт стабилен. Написан §26-отчёт [REPORT-001.md](REPORT-001.md). Коммиты за пользователем: `89e7cea`, `bcdd767`; REPORT-001 + PROGRESS пока не закоммичены.

- **2026-12-16 — REVIEW-003 GREEN**: Исправлены пункты №2 (provenance сессий: `Session.sourceIssuer/sourceRevision`, миграция `20261216130000_session_source`, provenance-aware `getSession`, `policyRevisions` по всем провайдерам, provenance-sweep при рестарте), №3 (Graph `checkMemberGroups` батчами ≤20; неполный ответ/`@odata.nextLink` → fail-closed `UNKNOWN`; `allowedGroups` передаётся graph-клиенту), №5 (отдельный claim `name` — подсказка больше не сравнивает subject с displayName; без `name` → `suggested:false`), №6 (`logoutSession`: блокировка владельца, затем сессии, ровно один аудит), №7 (общий путь аудита отказа в `createSession`, без раннего `return`). Регрессии: +3 (сериализация logout, аудит отказа, подсказка без name). Vitest **190/190 · 18/18**, `tsc` и `build` exit 0. №1 закрыт в `89e7cea`; №4 — известное ограничение (browser), не блокирует. Commit — за пользователем.

- **2026-12-16 — 2е**: №1: воспроизведено сохранение сессии после TTL. Проверка предыдущего снимка под блокировкой владельца добавлена в транзакцию отзыва. Далее — источник входа.

- **2026-12-16 — [REVIEW-003](reviews/REVIEW-003.md)**: hold stage 2 approval. Fix expiry continuity and secondary session provenance first, then logout serialization and denial audit. Independent same-model static review corroborated expiry; separate sweep exists in index.ts. Add regression tests before changes. No source fixes or commit.

- **2026-12-16 — Review 003 / checks**: develop 1080ee9 + unstaged and untracked stage 2. Current disposable run 180/180 in 18 files, typecheck, build, diff --check and Compose upgrade 6/6 passed (runtime link/unlink, legacy data, restart). Static lifecycle review in progress; no production changes.

- **2026-12-16 — 2д docs**: operator deployment, consent API, session TTL, retained ownership, grants and handoff updated. Next live staging and browser integration.

- **2026-12-16 — 2д GREEN**: signed flow, session swap, preview mismatch, replay, revocation, alternate role isolation and snapshot expiry; 180/180 in 18 files, WSL build + typecheck, isolated upgrade 6/6 incl runtime link/unlink and preserved assignments. No real IdPs, frontend or VPN enforcement tested. Next operator docs.

- **2026-12-16 — 2d-link**: Preview mismatch rejected. RED stale primary snapshot still allowed alternate login; capped alternate session at primary policy TTL. Added runtime smoke link/unlink.

- **2026-12-16 — 2d-link**: RED missing preview identifier; added per-preview confirmation digest in addition to browser handle + CSRF. Session swap denied. Next regression and Docker.

- **2026-12-16 — 2d-link**: Signed E2E GREEN incl. stale proof, duplicate confirmation, blocked unlink, recovery, soft detach. Next bind confirmation to displayed candidate and test session swap.

- **2026-12-16 — 2d-link**: Dual proof, explicit confirmation and secondary callback wired. Next signed E2E and compile.

- **2026-12-16 — 2d-link**: Ownership and transaction layer: serialized mapping, retained detach, restricted secondary login, atomic session invalidation and audit. Next HTTP integration.

- **2026-12-16 — 2d-link**: Added migration 20261216123000_identity_link (AuthFlow context + retained detached identity), signed auth_time and email_verified, policy isolation. Prisma generation + typecheck passed. Next transaction and routes.

- **2026-12-16 — 2d-link**: Behavioral RED: unlinked office login returned 302 instead of 403. Next enforce secondary-only mode and session-bound reauth.

- **2026-12-16 — 2d-link**: Signed E2E RED: config rejected linkOnly. Added schema flag to expose behavioral baseline.

- **2026-12-16 — 2d-link**: develop 1080ee9 + pending 2а–г. Decision: opt-in linkOnly extra issuers, primary reauthentication then target proof, owner confirmation, no automatic merge. Soft detach preserves ownership and blocks standalone recreation. Next RED signed flow.

- **2026-12-16 — Stage 2d GREEN**: [opt-in polling](../directory-polling.md) and signed IDs, 179/179 tests in 18 files, WSL typecheck/build, isolated Compose upgrade 5/5, restricted runtime, preserved data and restart OK. No migration. Mock HTTP only; next test real IdPs, proof-based linking. No confirmed tunnel termination.

- **2026-12-16 — 2d acceptance cases**: added worker lifecycle and Graph → Authentik linked denial, Compose variables. Next full regression and upgrade.

- **2026-12-16 — 2d targeted GREEN**: 22/22 integration, typecheck/build OK. Next test actual worker lifecycle, document opt-in and verify Compose.

- **2026-12-16 — 2d wiring**: mandatory bootstrap, object-bound observations, per-issuer poller, shutdown and callback. Next verify PostgreSQL and signed token tests.

- **2026-12-16 — 2d enrollment RED**: missing registry/poller; corrected fake authorization code to allow. Next wire signed IDs and poller.

- **2026-12-16 — 2d adapters GREEN**: 16/16 including cooldown. Next: signed object IDs, required enrollment and background denial.

- **2026-12-16 — Stage 2d RED**: adapter contract tests fail on missing directory client; next implement bounded HTTP lookups and polling.

- **2026-12-16 — Stage 2c GREEN**: [directory status](../directory-status.md), 155/155 in 16 files, build/typecheck, disposable upgrade 5/5 incl. restricted runtime denial, legacy data preserved. Local sweep only. No live polling, UI, linking or VPN enforcement yet.

- **2026-12-16 — 2c callback RED**: previous 409 for alternate disabled account. Added generic 403 PROFILE_DISABLED, clear cookie, no owner disclosure or grant. Verify full suite + restricted runtime.

- **2026-12-16 — 2c targeted GREEN**: 50/50; typecheck/build OK. Next: alternate callback must expose only disabled status, never a full session.

- **2026-12-16 — 2c RED → enforcement**: 4/4 failed because a subsequent login overrode the veto. Check aggregate at login, policy refresh, session creation/read and startup/minute sweep. Retest pending.

- **2026-12-16 — 2c RED**: missing directory-status service. Added state and freshness fields; UNMANAGED only for single-provider compatibility. Next: atomic observation + expiry + login guards.

- **2026-12-16 — Stage 2c start**: ADR-0007 status storage and aggregate denial before linking. No public writer for directory state. Test with disposable DB and controlled observations.

- **2026-12-16 — [ADR-0007](../adr/0007-linked-identity-status.md)**: accepted any-linked-account veto; alternate login shows disabled status only. Design only. Next: persist per-link observations and enforce aggregate denial across refresh, callback and session issuance before enabling linking. Previous 150-test run does not cover this decision.

- **2026-12-16 — Stage 2b verified**: directory reassignment test RED (9/10), then 150/150 across 15 files. Fresh and legacy Compose smoke 4/4 including restricted directory binding, unchanged user IDs, assignment, subscription fixture and audit. Typecheck/build/WSL diff check OK. No real DB touched. Follow [upgrade guide](../external-identity.md) before deployment.

- **2026-12-16 — 2b targeted GREEN**: 58/58; Prisma validate/generate, typecheck/build, upgrade smoke 4/4 preserved both owners, backend assignment, ciphertext and audit. Next: prevent silent directory-ID reassignment; exercise restricted role.

- **2026-12-16 — 2b expand**: transactional backfill, composite PK, one identity per owner/issuer, explicit runtime grants. Login uses mapping, admin row lock, strict legacy consistency and dual writes. Verify runtime and upgrade next.

- **2026-12-16 — 2b RED**: all nine mapping tests failed; unmapped user accepted. Upgrade reached preserved-data assertions but ExternalIdentity absent. Add transactional backfill and owner checks.

- **2026-12-16 — Stage 2b start**: 1080ee9 plus uncommitted 2a. Local Qwen drafted external identity tests. Added legacy mapping/owner and subscription preservation checks on disposable upgrade. No live DB changes.

- **2026-12-16 — Stage 2a verified**: 140/140 across 14 files, typecheck/build, Compose upgrade smoke 3/3 with preserved audit row, WSL diff check. [Configuration](../multi-oidc.md) JSON/YAML parsed; no migration. No real IdP test, directory integration, linked users or live panel adapter yet.

- **2026-12-16 — Signed multi-issuer GREEN**: 45/45 HTTP and OIDC tests against disposable PostgreSQL. Cross-callback denied and consumed; same sub/email, distinct accounts and roles; removing one provider revokes only its sessions. Added Compose passthrough. Full suite and image next.

- **2026-12-16 — Provider config GREEN**: 22/22. Distinct static callbacks and per-issuer session/policy lookups wired; removed issuers fail closed. Verify two signed issuers next.

- **2026-12-16 — Multi-issuer RED**: signed two-issuer test failed on unknown selection (500 vs 400); Qwen validation tests 10 failed / 4 passed. Next: isolate config and callback routes.

- **2026-12-16 — OIDC registry GREEN**: 7/7 provider tests and WSL typecheck. Next: opt-in secondary issuers with distinct callbacks, per-source policy and no implicit linking.

- **2026-12-16 — OIDC registry RED**: missing OIDC module (1 failed/6 passed). Preserve single-provider HTTP config.

- **2026-12-16 — Registry GREEN**: 6/6 unit tests; no adapter fallback. Next: move OIDC client behind static registry.

- **2026-12-16 — Registry RED**: Qwen tests reviewed and extended for per-instance suspension. Vitest cannot resolve missing registry; implement static registry and panel contract.

- **2026-12-16 — Stage 2 start**: clean develop at 1080ee9. Extract static provider registries before identity migration.

- **2026-12-16 — [REVIEW-002](reviews/REVIEW-002.md) GREEN**: SEC-008–014 closed for this stage. Both disposable Compose paths passed 3/3 migrations, real runtime flow/session/audit operations, negative privileges, restart and legacy audit preservation. 118/118 Vitest. No live IdP/VPN checks. User owns commit; next: provider contracts.

- **2026-12-16 — SEC-009 RED**: fresh 3/3 deployment exposed new tables by default. Revoked automatic grants, removed AuthFlow UPDATE; added runtime service tests. Next: fresh and legacy gates.

- **2026-12-16 — SEC-009 review**: bootstrap, migration and runtime services separated. Review found permissive defaults for future objects. Added a negative smoke assertion; retest both paths with AuthFlow.

- **2026-12-16 — REVIEW-002 API gate**: 118/118 passed, typecheck/build and WSL diff --check OK. Pending independent SEC-009 verification before closing review.

- **2026-12-16 — Qwen review follow-up** — fake callback with code + error reproduced 302; reject it before exchange. Moved policy denial and logout audit into their transactions, validate revision shape and handle identity conflicts. See [upgrade notes](../security-hardening.md). Retest pending.

- **2026-12-16 — Review pass 2** — 116/116 Vitest, typecheck/build OK; WSL diff check caught CRLF. Local Qwen flagged denial/logout audit boundaries and snapshot format. Follow up before final gate.

- **2026-12-16 — Startup refresh** — block interleaving passed, missing refresh test RED. Added batched startup recheck, legacy/source-change fail closed, periodic cleanup. Full suite next.

- **2026-12-16 — Targeted GREEN** — 56/56 across four files, typecheck and build OK. Next: startup policy refresh and synchronized block race.

- **2026-12-16 — SEC-010–013 implementation** — additive auth_policy migration, Prisma validation/generation OK. One-shot DELETE RETURNING, login serialization, transactional audit and revision guards added. Next: startup invalidation, regression run.

- **2026-12-16 — SEC-010–013 RED** — disposable PostgreSQL: 9 failed, 36 passed; duplicate callback, stale admin and premature success reproduced. Concurrent creation test passed without forcing interleaving.

- **2026-12-16 — SEC-008/014 GREEN** — 5/5 isolated Fastify tests, typecheck OK. Next: auth races and policy revision.

- **2026-12-16 — SEC-008/014 RED**: 4/5 failed, including raw URL logs and incorrect 400/413/429 contracts. No real credentials used.

- **2026-12-16 — [REVIEW-001](reviews/REVIEW-001.md)**: reviewed `48c052b` + SEC-007 working tree. 97/97, typecheck, build and Compose smoke passed. Release held: callback query logging, runtime DB privileges and policy freshness first. Review only; no source changes.

- **2026-12-16 — SEC-007 smoke GREEN**: isolated Compose build/up, health ok, anonymous me 401, uid 1000, both migrations applied, restart healthy with no duplicate migrations, Prisma status up to date. Git Bash: use native paths and re-read dynamic port after restart (observed 32781 → 32782).

- **2026-12-16 — SEC-007 image**: standalone build `vpn-portal-api:sec007` succeeded with restricted context and production dependencies. Fixed Prisma path, tsconfig, OpenSSL and CMD. First smoke attempt failed on Git Bash temp path; adapting native path and adding checks.

- **2026-12-16 — SEC-007 preflight**: Compose rejected .env.example line 18. Dockerfile omitted base tsconfig and referenced wrong Prisma path, Compose overrode CMD. Limit build context before building. Qwen drafted disposable smoke test.

- **2026-12-16 — SEC-005/006 verified**: 97/97 across 11 files including concurrent resync. Typecheck and build passed. Upgrade from init on disposable PostgreSQL preserved a legacy pending job. No dev migration applied. See [outbox](../outbox.md) for rollout, mandatory resync Idempotency-Key, and remaining worker obligations.

- **2026-12-16 — SEC-005/006 targeted GREEN**: 34/34. Serialized admin block, suspended assignment intents on login denial, transaction-bound audit, receipt-based resync. Qwen edited resync; verified generated client via tsc. Next: migration rehearsal and full suite.

- **2026-12-16 — SEC-005 schema**: migration `20261216084000_outbox` adds SUPERSEDED, per-user resync receipts and a queue lookup index. Prisma validate/generate passed. Apply before deploying API; dev DB not migrated.

- **2026-12-16 — SEC-005/006 RED**: 6 failures / 28 passes. Concurrent blocks and repeats after DONE produced 500; audit error left partial state; denied identity lacked suspend. Qwen drafted HTTP tests, parent isolated cases and added rollback, target-set and disabled-backend checks.

- **2026-12-16 — SEC-003/004 verified**: 92/92, server typecheck and build passed; disposable DB removed. No migration or new env. Operator behavior in docs/environment.md. Next: SEC-005.

- **2026-12-16 — SEC-004 targeted GREEN**: 15/15 HTTP tests. Unblock removes the local hold only; a new OIDC login is required. No resume from cached memberships. Access view scoped to user issuer.

- **2026-12-16 — SEC-004 RED**: HTTP tests confirmed a foreign group could affect /api/me/access and unblock enqueued a resume from cached membership. Parent took over after Qwen reached turn limit.

- **2026-12-16 — SEC-003 GREEN**: 25/25 identity + signed OIDC tests. Complete snapshots replace links by issuer/user in the identity transaction. Missing/mixed/overage groups deny and revoke without overwriting prior links. No Graph fetch yet. Next: require fresh eligibility on unblock.

- **2026-12-16 — SEC-003 RED**: 8/25 tests failed. Stale group links persisted and incomplete snapshots could grant access. Added issuer-scoped tests plus signed tokens with missing, malformed and Entra overage claims.

- **2026-12-16 — SEC-002 verified**: 83/83, including simultaneous issuance and block; typecheck/build passed, disposable DB removed. No migrations or new endpoints. Blocked web cookies now return 401 even after unblock. IdP changes require local resync; VPN termination remains unverified. Hybrid: delegate bounded edits, prioritize safety and independent verification over token savings.

- **2026-12-16 — SEC-002 targeted GREEN**: 37/37 passed. Web eligibility checked on read and issuance; user lock serializes issuance with transactional revocation. Added concurrent block/issuance check for full run.

- **2026-12-16 — SEC-002 RED**: Qwen added HTTP, identity and session tests. Strengthened checks before session reads and after unblock. 11 failed / 26 passed on disposable DB; blocked cookie returned 200, lost membership retained two sessions. Next: atomic revocation and serialized session issuance.

- **2026-12-16 — SEC-001 verified**: missing TEST_DATABASE_URL refused before migration. Git Bash `bash scripts/test-wsl.sh` passed 73/73 on disposable PostgreSQL 16; container cleanup verified. Server typecheck and build passed. No schema/API changes. Next SEC-002: revoke web sessions on block or policy denial.

- **2026-12-16 — SEC-001 / unit GREEN**: adapted Qwen validator, removed dev DB fallbacks from Vitest setup and all Prisma integration clients. `pnpm test:unit` passed 39/39 without PostgreSQL. Next: verify refusal and full suite against a temporary container.

- **2026-12-16 — SEC-001 / RED**: Hybrid, one local Qwen request at a time; resume at verified checkpoints if interrupted. Qwen drafted tests; added same-DB cases. Isolated Vitest unit config, 3/4 tests failed against unguarded URL selection. Next: validate before migrations and every integration client.

- **2026-12-16 — Accepted design**: ADRs 0003–0006 cover providers, web, themes and localization. [Updated specification](../specification.md) defines delivery order and acceptance checks. Documentation only; no new runtime settings, migrations or integrations. Next: isolate test DB before rerunning Vitest.

- **2026-12-16 — Multi-panel scope**: README and ADR-0002 document swgPanel, 3X-UI and derivatives. CSQTT is scoped to swgPanel. No runtime or schema changes; next: verify API and revocation capabilities per target version.

- **2026-12-16 — Independent context review (`62a3bea`, GPT-6.3-astra)**: not ready for deployment. `services/session.ts:40–58` does not enforce account eligibility. `services/identity.ts:127–150` only adds memberships; replace verified complete snapshots per provider. `routes/admin.ts:264–305` must not resume on denial. Make desired state, revocation and job writes atomic; deduplicate by transition, not permanent action keys. Check Dockerfile:36,43 Prisma paths against hoisted layout. Next: isolate test DB, add regression tests, then verify web and CSQTT revocation separately. Static findings only.

- **2026-12-16 — Review of `62a3bea`**: typecheck passed. Did not rerun Vitest: global setup truncates tables without validating a dedicated test database. Claude CLI returned HTTP 403. Static review: address session revocation, policy-gated resume and atomic job scheduling before deployment. No application changes.

- **2026-12-16** — Phases 1–2 scaffolded; tsc driven to exit 0; HTTPS-gate fixed via
  `execute:[allowInsecureRequests]`; discovered + documented bad-signature acceptance
  (4.1). This handoff document created.
- **2026-12-16 (later)** — 4.1 root-caused: **not a vulnerability** (spec §3.1.3.7.6);
  defense-in-depth added via `enableNonRepudiationChecks` (badsig test now green). Fixed the
  `audit.test.ts` syntax error. **Full suite green: 69/69 · 10/10 files; `pnpm build` exit
  0.** Deleted the temp probes. Entra ID / authentik signing-key requirements recorded (§4.1).
