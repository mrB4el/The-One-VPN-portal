# The-One-VPN-portal — Development Log & Handoff

> **Living document.** Update this file after every step so another LLM (or a human)
> can pick up the work cold, without re-deriving context. Keep the "Current state"
> snapshot at the top accurate; move finished items from *Open issues* into *Done*.

- **Last updated:** 2026-12-16 (UTC+7)
- **Branch:** `main` · **Repo:** `git@github.com:mrB4el/The-One-VPN-portal.git`
- **Commit status:** ⚠ nothing from phases 1–2 is committed yet (all untracked/modified).

---

## 0. What this project is

Self-service **VPN Control Plane** — an identity/provisioning panel, not a dataplane.
Authoritative spec: the ТЗ (pasted in session) + `docs/adr/0001-stack.md`.

**MVP scope:** OIDC login (Authentik / Microsoft Entra ID) → find-or-create a local
profile on first login → check membership against allowed VPN groups → issue only the
user's own VPN config + subscription link → revoke access when the IdP deactivates /
removes the account or the user leaves the allowed group. First backend adapter:
`swgPanel`, **CSQTT only**. Dataplane, VPN servers and statistics stay with the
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
| `oidc.test.ts` | ✅ **7/7 pass** — bad-signature case now rejected (§4.1 resolved) |
| Full vitest suite | ✅ **69/69 pass · 10/10 files** (2026-12-16) |
| `pnpm build` | ✅ **exit 0** (`tsc -p tsconfig.json`) |
| `docker build` / `compose` | ⏳ not yet verified |
| Git | ⚠ phases 1–2 uncommitted |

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

### 4.2 Multi-OIDC + identity linking (Phase 3 — requested by user)
User wants **several OIDC providers configured at once** and to **link users across
providers by matching email + name** (e.g. the same person authenticating via Entra ID
*and* Authentik). **Not started; design not written.**

**Conflict to resolve:** current identity key is `@@unique([issuer, subject])` and the
ТЗ says "never expose other users' identifiers" / "no duplicates on retry". Linking by
email/name needs a separate binding entity + migration, and an **account-takeover risk
analysis** (an email can be claimed/re-used by a different provider; displayName can
collide). Decide: link-on-login vs admin-confirmed link; which attribute is authoritative;
what happens on mismatch. Record the decision as a new ADR.

### 4.3 Verification debt
- ✅ Full `vitest run` **green end-to-end: 69/69 tests · 10/10 files** (2026-12-16).
  (`audit.test.ts` had a syntax error — a missing `}` in a type annotation — that made
  esbuild collect 0 tests; fixed.)
- ✅ `pnpm build` **exit 0**.
- ⏳ `docker build -f apps/server/Dockerfile .` and `docker compose up -d --build`
  still not verified (Dockerfile v2 + compose never built).
- ⏳ `prisma migrate status` not re-checked.

### 4.4 Deliverables not produced
- **§26 report** (the 8-point format) for the completed stages — not written.
- **Git commit** — nothing staged/committed.
- **swgPanel adapter worker** — admin endpoints create `SyncJob` rows (PENDING), but
  the job-processing worker is not implemented yet.

---

## 5. Next steps (suggested order)

1. ~~Root-cause 4.1~~ ✅ done (defense-in-depth; §4.1). ~~Full suite + build~~ ✅ done.
2. Verify **docker build/compose** + the live-session revoke path (ТЗ §27).
3. Write the **§26 report**; **commit** phases 1–2 (temp probes already deleted).
4. Design + implement **Phase 3** (multi-OIDC + linking) as a new ADR + migration.
5. Implement **swgPanel (CSQTT) adapter worker**.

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

- **2026-12-16** — Phases 1–2 scaffolded; tsc driven to exit 0; HTTPS-gate fixed via
  `execute:[allowInsecureRequests]`; discovered + documented bad-signature acceptance
  (4.1). This handoff document created.
- **2026-12-16 (later)** — 4.1 root-caused: **not a vulnerability** (spec §3.1.3.7.6);
  defense-in-depth added via `enableNonRepudiationChecks` (badsig test now green). Fixed the
  `audit.test.ts` syntax error. **Full suite green: 69/69 · 10/10 files; `pnpm build` exit
  0.** Deleted the temp probes. Entra ID / authentik signing-key requirements recorded (§4.1).