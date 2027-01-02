# The-One-VPN-portal — Development Log & Handoff

> **Living document.** Update this file after every step so another LLM (or a human)
> can pick up the work cold, without re-deriving context. Keep the "Current state"
> snapshot at the top accurate; move finished items from *Open issues* into *Done*.

- **Last updated:** 2026-12-31
- **Current release:** 1.21.0 (`856495b`), live 2027-01-02. S3 backup pgfresh115 06:54 UTC (8.31 MB). Health, SPA, providers and CORS verified. Worker running; no live client issued.
- **Previous release:** 1.20.1 (`310cac7`), live 2026-12-31. Branch CI 52999514292, tag CI 53001255532 green (first tag run 53000424038 failed once at web manifest verification; tag re-pushed to the same commit). Backup `pgfresh115` 16:34 UTC 8.26 MB. `/healthz` and providers verified. No migration. Authenticated live UI not tested.
- **Previous release:** 1.20.0 (`de48555`), live 2026-12-31. CI 52995814195 / 52996430933 green. Backup `pgfresh115` 16:12 UTC 8.19 MB. API/SPA/version, CORS and providers verified. Web/API/Postgres healthy; Worker running without healthcheck. Queue panel drill-down and retry passed in disposable Edge demo including 375px layout, not tested with live login.
- **Previous release:** 1.19.1 (`5fd95ce`), live 2026-12-31. CI 52991238800 / 52991864400 including logical restore passed. 479 server, 94 web tests. S3 `pgfresh115` 15:41 UTC, 8.14 MB. No migration. Health, footer, SPA, providers and CORS verified. Web/API/Postgres healthy, Worker running without healthcheck. No real device operations during smoke.
- **Previous release:** 1.19.0 (`977a559`), live 2026-12-31. CI 52977661143 / 52978269517, S3 backup 14:09 UTC. Health, SPA, providers and CORS verified.
- **Previous release:** 1.18.2 (`74c84a3`, tag `v1.18.2`), live 2026-12-31: CI 52962472212 / 52963205561 green, `pgfresh115` S3 backup 12:26 UTC, no migration. Web/API/Postgres healthy, Worker running without healthcheck. Verified footer, healthz, providers and CORS. Owner confirmed removal and successful new issuance after rollout.
- **Previous release:** 1.18.1 (`71ccc33`), LucX .435 support, deployed 2026-12-31.
- **Previous release:** 1.18.0 (`e3962fa`, tag `v1.18.0`), live 2026-12-31: CI 52937944207 and 52938683490 green, `pgfresh115` S3 backup 09:28 UTC, no migration, web/API/Postgres healthy.
- **Previous release:** 1.17.0 (`2b5bb72`, tag `v1.17.0`), live 2026-12-31: branch CI 52928803078 and tag CI 52929513927 green, `pgfresh115` S3 backup 08:31 UTC, migration applied, `/healthz` 1.17.0, web/API/Postgres healthy. Authenticated UI not tested.
- **Previous release:** 1.16.0 (`78948e3`, tag `v1.16.0`), live 2026-12-31: branch CI 52921816372 and tag CI 52922364227 green, GitHub release published, fresh `pgfresh115` S3 backup (07:23 UTC), IMAGE_TAG 1.16.0, health/SPA/CORS/providers verified, web/API/Postgres healthy, worker running unknown. No migration. `main` not promoted (protected). Older release notes below are historical.
- **Working tree (next):** read-only per-device reconciliation: `XuiClient.observeDevice`, ADMIN `POST /api/admin/panels/observe-device {deviceId,backendId}`, «Check on panel» button in user details. No writes, repair or revocation proof; errors collapse to `unknown`. Unreleased.
- **1.17.0 — panel archiving:** migration `20261231090000_retire_xui_panel` (`Backend.retiredAt`, definer `retire_xui_panel`), `POST /api/admin/xui/retire {id,revision,acceptUnverified}`, «Archive» button. History kept; unverified keys reported and need explicit acceptance; irreversible. DeepSeek review found and we fixed a false zero and a lock-order deadlock. Server 475, web 91.
- **Working tree:** P0 local denial reconciliation: recheck explicit denial under user lock, repair missing suspension jobs through outbox, preserve failed jobs and audit changes. Disposable PostgreSQL focused test RED (0 vs 2) → GREEN. A failed owner does not stall the sweep. Minute scheduler integrated; shutdown waits for in-flight sweep. This does not prove remote revocation.
- **Working tree P0:** Safe API/worker startup stage and reason diagnostics. XUI 401/403 on revocation now terminal PANEL_AUTH_REQUIRED, manual admin retry after credential repair only. No reinterpretation of ambiguous legacy failures. Explicit ADMIN reassignment via restoreVersion after policy recheck and completed per-device suspensions; no reuse of prior secrets. Focused HTTP RED → GREEN for 401/403 and concurrent reassignment. Independent static review passed for restore/retry. Reproduced lease expiry during panel inspection: before clients/add, recheck policy and renew only a still-owned live attempt (focused 6/6). This cannot cancel a POST already accepted by the panel.
- **Directory and issuance:** Authentik primary direct named root membership loss now drops stale groups, denies access and queues suspension. Incomplete/older observations cannot restore dropped roles during login (both reproduced as ADMIN instead of USER; focused directory + identity 60/60). No group-level proof for Graph, inherited groups, secondary issuers or deployments without directory polling. Verify actual Authentik response shape before rollout. Interrupted provision with saved ownership now allows verified cleanup; no revival during removal. Final local checks: server 444/444 (31 files, disposable PostgreSQL), web 88/88, both builds and typechecks passed. No migration or rollout. Live CSQTT session termination, reconnect denial and unrelated-client isolation remain unverified.
- **Audit fixes:** New XUI create/update/rename events retain backend target IDs after deletion. Operator identity enriched in admin audit. Both reproduced before fixes; HTTP/editor/reconciliation tests 74/74 and server typecheck passed. No edits to historical audit events.
- **LucX deployment:** New standalone panel on `mcc-ru-1` is running. Operator rotated credentials; HTTPS sign-in verified on `3.12.0-lucx.434`. See below.
- **Live 1.13.0** (`9a022c5`, tag `v1.13.0`): GitHub release published, three GHCR images verified, Coolify IMAGE_TAG 1.12.0 → 1.13.0. `https://sos.mcc-soft.de/healthz` ok, SPA asset has new panel editor strings, `/api/providers` 200, preflight 204 with sos CORS; Web/API/Postgres healthy, Worker running unknown. No migration. Server 349/349, web 77/77.
- **Production target:** `https://sos.mcc-soft.de` (TLS fixed; old portal host returns 503).
- **Released 1.14.1** (`0663a59`, tag `v1.14.1`): GitHub Release published; CI run 52449035672 success; three GHCR images verified. Includes accessGroups disable fix and optional `subBase` for CSQTT-only LucX profiles. Server 354/354, web 80/80, typechecks pass. Production deployment pending.
- **Live 1.14.0** (`1b72704`, tag `v1.14.0`): GitHub release, three GHCR images verified, Coolify IMAGE_TAG 1.13.0 → 1.14.0. `https://sos.mcc-soft.de/healthz` ok, SPA asset contains `memberCheckBase` and `3.12.0-lucx.434`, `/api/providers` 200, preflight CORS sos. No migration. Server 351/351, web 79/79, typecheck/build passed. Production `nsk` is LucX .434 per operator; verification fields still need configuration.
- **CSQTT Native verification:** profile fields `memberCheckBase`/`memberCheckKey` (encrypted, never returned). Only trusted HTTPS URL with `/api/clients` works; direct self-signed `:46002` and cert SAN mismatch rejected. Prefer CSQTT `webPath` behind the LucX site (e.g. `https://nsk.0xl.click/<webPath>/`) plus panel password.
- **Working tree after 1.12.0:** Separate connection and profile controls in editor. Explicit Native remove: free slot on verified panel absence, retain unresolved revocation and ownership record for operators. No automatic replacement; Strict, rotation and account suspension unchanged. RED → GREEN 4/4: Native fresh, existing, legacy and rotation. Worker checks old explicit removals read-only; keeps `removed_unverified` for follow-up and logs `device.slot_released`.
- **Retry contract:** ADMIN `POST /api/admin/jobs/retry-failed` accepts `{jobs:[{id,attempts}]}` (1–200 distinct), returns `{queued,skipped}`. Per-row `/retry` returns `{sourceId,jobId}`. Display `PANEL_OFFLINE`, `REVOKE_PENDING`, `PANEL_REMOVED_UNVERIFIED` and optional issued device `revocationError` (same safe codes or `FAILED`).
- **Live 1.12.0** (`509275b`): develop/tag CI 52239389450/52240045706 passed. GHCR images, release, Coolify tag, public API and SPA verified. Production audit confirmed worker.recovery → worker.suspend DONE on attempt 6 for legacy VLESS. Legacy CSQTT BACKEND_UNAVAILABLE remains FAILED (not retryable); panel absence and member revocation unknown. No manual retry. Never certify Native key removal from panel absence.
- **2026-12-28 · Review:** Reproduced hung GUID probe, failed retry lease reclaim and missing cooldown. Bound probe to 10 seconds, permit administrator retry of bound LEASE_EXHAUSTED removals, space recovery checks by 5 min. REVOKE_PENDING auto-recovery limited to attempts 6–7; ongoing PANEL_OFFLINE probes continue. Full post-review server 345/345, typecheck/build and diff check passed.
- **2026-12-28 · SPA:** Retry failed confirms visible eligible jobs and panel IDs. RU/EN diagnostics and employee polling stop on failed revocation. Button verified live, disabled with no eligible jobs. Panels editor redesigned into user connections / server profiles with on-demand form and labelled facts; web 77/77, production build passed, narrow preview checked. Not deployed.
- **Native capacity rule:** explicit remove releases the slot after panel absence; failed job and remote identity retained for operators (`removed_unverified`, `panel_absent`), audit `device.slot_released`. Read-only legacy recheck. Owner UI hides retired slot.
- **Branch:** `develop` · **Repo:** `git@github.com:mrB4el/The-One-VPN-portal.git`
- **Historical release:** v1.14.0 (`1b72704`) verified live. No migration. No Strict downgrade.
- **2026-12-28:** Integration red → green for racing ADMIN retries and offline recovery; Native fixture now distinguishes panel absence. Owner diagnostic RED → green: safe projection by owner and exact intent key. Disposable PostgreSQL 345/345 (28 files), server typecheck/build, changelog gate passed. No migration. Deployment requires operator approval: a legacy removal may run on startup. Pre-1.12 BACKEND_UNAVAILABLE is ambiguous; no automatic retry or reclassification.
- **2026-12-25 · Working tree v1.11.1:** Web reveal rejected non-HTTPS CSQTT payloads. Reproduced with synthetic URI; now allow bounded `csqtt://` for CSQTT only as text/QR. Web 70/70, typecheck and builds passed. No server logic changes. Published and deployed; owner check separate.
- **2026-12-25 Native:** Temporary client on LucX .431 returned the shared inbound link initially, then a different stable link. Confirmed panel cleanup and original seven records; no member or traffic guarantee. Native compares two samples with the shared baseline on both sides. A failed removal confirmation blocks replacement. Real portal issuance not tested. Candidate checks: server 343/343, web 65/65; typecheck and builds passed.
- **Working tree, 2026-12-25:** Newly enabled assignments on creation capture an upper user ID. The 3X-UI worker scans at most 16 accounts per transaction, rechecks group policy and status, and shares the normal reservation/outbox path. Cursor progress is atomic with jobs. No retroactive sweep of older panels. No migration. Server 342/342 and web 65/65 passed, typecheck/build passed.
- **LucX:** Optional automatic CSQTT key from the sole local inbound, pinned same-origin HTTPS proxy only. Native clients/links uses the shared fallback and does not prove individual revocation. See docs/connecting-xui.ru.md. nginx syntax and negative routes checked in isolated Docker; live proxy, issuance and cleanup still unverified. No production changes.

## Production — 2026-12-29

- Released and deployed 1.15.0 (`82cc25f`, branch CI 52533937542, tag CI 52534720536, three GHCR manifests verified). Fresh PostgreSQL volume `pgfresh115` created on operator request; old `pgdata` detached, retained for rollback. Both S3 volume backup jobs succeeded; no restore test. Do not mount both into the same PGDATA.
- Production Compose matches v1.15.0 docker-compose.coolify.yml except volume pgfresh115. Removed all seven FRESH_ overrides and cleared old OIDC, group and primary XUI settings in Coolify. XUI_PROFILES=[], XUI_PORTAL_PROFILES=true, COMPOSE_PROFILES=xui. Restart verified: web/API/Postgres healthy, worker running without startup errors; daily backup bound to pgfresh115. Bootstrap admin uses existing Coolify setting. Health, SPA, CORS verified, 0 providers. Configure identity and panels anew; previous external clients are not revoked by reset.

## Startup incident — 2026-12-29

- Missing runtime permissions on XuiToken stopped startup. Restored migration settings and verified `/healthz` and `/api/providers` returned 200.

## Earlier work — 2026-12-29

- Production 1.14.1 verified via healthz. Catalog: unavailable unassigned portal candidate. Recovery contract: GET /api/admin/xui targets may include removalRevision (UUID) for an unreferenced portal entry, including unavailable. ADMIN+CSRF POST /api/admin/xui/profiles/remove {profile,revision:removalRevision} → {removed:true}; stale/in-use/static 409. No upstream mutations. Profile-only changes: server 354/354 incl. probe/removal race, web 83/83, builds and typechecks passed. Additional connection removal: POST /api/admin/xui/remove {id,revision}; apply 20261229140000_remove_unused_panel and updated grants. Disabled only, no BackendUser/VpnDevice/SyncJob rows; preserves audit events (backendId becomes null via FK). Combined tree: server 354/354, web 87/87, both typechecks and builds passed. Local Coolify smoke passed including runtime-role deletion, no general DELETE grant and baseline privilege restoration. Working tree only; no production removal or rollout. Local removal overwrites both encrypted records with a non-secret marker, reuses slots on registration and requires no DELETE grant. Rollback to older builds requires handling retired slots (old builds see unavailable records). Root-only subBase reproduces save/load validation mismatch, but actual production input is unknown.

### CSQTT Native onboarding — 1.14.1 live, profile recovery in progress
- CSQTT-only LucX profile registration now allows omitting `subBase` (server verifies local CSQTT on LucX; VLESS/AWG/static profiles stay strict). Web form no longer requires it. Implemented and tested: server **354/354**, web **80/80**, typechecks pass. Released in `v1.14.1`; healthz confirms 1.14.1. Portal admin login verified.
- Coolify terminates TLS at Traefik, not LucX cover. Setting `webPath` alone does not publish an API here. Plan an isolated loopback proxy sharing the LucX network namespace, routed through Traefik only for GET `/csqtt-member/api/clients`, with verified API/worker egress allowlist at the edge. Keep 46002 unpublished. Test denied requests and authenticated JSON before saving `memberCheckBase` + `memberCheckKey`; do not turn on `autoMember` (Strict).
- Deployed `memberproxy` (nginx, shared LucX network namespace, `infra/lucx/member-sidecar.conf`). Traefik restricts the exact HTTPS GET to the verified API/worker egress via ClientIP. External GET 404; portal API without key 403, query 400, POST 404. Authenticated read, portal registration, issuance and revocation still pending.
- 2026-12-29: WireTurn Android with operator-created client connected and loaded websites after a host firewall exception. TURN packets reached net0 but not Docker. On mcc-ru-1 `mcc_scanner_block` ingress now returns before the IPv4 source drop only for the four approved TURN ranges to the local public IP UDP 46000 (original direction, new/established, after invalid/untracked drop). Rule `lucx-csqtt-46000` verified live and saved in `/etc/mcc-scanner-block.nft` with adjacent `.before-csqtt-1798517199` backup; nft -c passed, service enabled. Keep the exception in any external firewall generator. No routing changes. Manual client success is not a portal E2E test.

### 1.14.1 hotfix
- Released in `v1.14.1` (`0663a59`); GitHub CI/images/release verified. Production deployment pending.
- Cause: disabling a panel compared `accessGroups` arrays by reference, returning 400 `INVALID_REQUEST` / “Check the request parameters.” Fixed by comparing normalized `policyGroups(...)`, leaving other policy checks strict.
- Verification: RED integration test in `apps/server/test/integration/xui-editor.test.ts`; server **351/351**, server typecheck/build passed. Web unchanged (last verified 79/79).
- Next: release `v1.14.1` through CI/GHCR, then Coolify `IMAGE_TAG=1.14.1` and verify `/healthz`, SPA asset and `/api/providers`.

### LucX via Coolify (new separate instance)
- Target: Coolify project `Last hope VPN` → `production`, server `mcc-ru-1` (`api-backend-01.mcc-soft.de`, IP `178.236.240.9`), domain `lucx.mcc-soft.de`, SQLite in Docker volumes.
- Coolify resource created: service `lucx` (UUID `hurvjn8wvxw9vz8y4wra6g2g`), **Running (no healthcheck)** on 2026-12-29; its compose service is `lucx`.
- Compose baseline: image `ghcr.io/alexeylcp/lucx-ui:v3.12.0-lucx.434`; `expose: 2053`; `cap_add: NET_ADMIN, NET_RAW`; env `XUI_ENABLE_FAIL2BAN=true`, `XUI_SKIP_HSTS=true`, `XUI_PORT=2053`; named volumes `lucx_db:/etc/x-ui`, `lucx_cert:/root/cert`, `lucx_acme:/root/.acme.sh`.
- DNS A verified. Coolify → Resource settings → Manage Domains: HTTPS on internal port 2053. HTTP 302, trusted Let’s Encrypt HTTPS 200, browser sign-in form verified.
- CSQTT only: inbound #1 `CSQTT Native`, public host `lucx.mcc-soft.de`. Added `/dev/net/tun`, `46000:46000/udp`, `lucx_bin:/app/bin` (includes tunnel data), container IPv4 forwarding and loose rp_filter (all/default). No web port 46002 published. The bin volume also retains other bundled binaries across image upgrades; review versions on upgrade.
- Stock image lacked CSQTT. Verified the .434 Linux amd64 release archive against GitHub SHA-256, extracted only `x-ui/bin/csqtt-linux-amd64`, uploaded via Cores. RTP listener logged on 46000; after container recreation Cores reports Running/installed and Inbounds shows one entry. Read-only sysctl tuning and BusyBox txqueuelen warnings at startup; no host sysctls modified. External UDP reachability, client traffic, portal integration and revocation unverified. Existing `nsk` unchanged.

---

**2026-12-25 · Release 1.9.1.** LucX inventory with restricted labels and disabled reasons; local AWG 3.0/3.1, CSQTT with Member API, local VLESS with its own HTTPS subscription base. ADMIN service edits use profile revision, encrypted storage and audit. Assigned endpoints cannot be replaced. Remote nodes are visible but denied before client operations. Server 339/339, web 65/65, typecheck and builds passed. Protocol tests use fixtures: verify real AWG 3.0 export, VLESS subscription and Member API on a disposable stand before rollout.

## 0. What this project is

Self-service **VPN Control Plane** — an identity/provisioning panel, not a dataplane.
Authoritative spec: the ТЗ (pasted in session) + `docs/adr/0001-stack.md`.

**MVP scope:** OIDC login (Authentik / Microsoft Entra ID) → find-or-create a local
profile on first login → check membership against allowed VPN groups → issue only the
user's own VPN config + subscription link → revoke access when the IdP deactivates /
removes the account or the user leaves the allowed group. Multi-panel design: see [ADR-0002](../adr/0002-panel-adapters.md).
swgPanel (CSQTT only) awaits upstream API support. Managed 3X-UI is implemented with real revocation measurements; dataplane, VPN servers and statistics stay with the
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
| Portal administrators | Uncommitted on 482a05e. Apply `20261225110000_manual_admin` before API rollout; publish SPA separately. [Usage](../../README.md#portal-administrators). |
| Managed XUI devices | Real 3.12.0 and 3.13.0 probe, issue, reveal, rotation, removal, two-device block and recovery passed. See §7 for tunnel measurements. |
| Coolify | v1.7.0 deployed and confirmed by production `/healthz`. Owner dashboard previously confirmed one issued VLESS connection; live LucX issuance and the full multi-profile UI path still need staged verification. |
| Account refresh | Pending devices use bounded metadata polling and explicit reveal. Latest 1.7.0 snapshot: web 61/61, server 329/329. |
| Toolchain | node **v22.24.0**, pnpm **9.15.9** (nvm, WSL). `node-linker=hoisted` → `node_modules` at repo root |
| `pnpm exec tsc --noEmit` | ✅ **exit 0 (clean)** |
| Dev Postgres | ✅ container `vpn-portal-pg-dev` (postgres:16-alpine), `127.0.0.1:5432`, user `portal`, db `portal`; migration `20261216041708_init` applied |
| Managed panels | 3X-UI 3.12.0/3.13.0 and LucX 3.12.0-lucx.431 support pinned profiles, ADMIN assignment, managed tokens, explicit workers, device issue/rotation/removal and owner delivery. LucX adds CSQTT URL and AWG 3.1 encrypted-file delivery. Global sweep remains the 3X-UI default. See §7 for version-specific measurements and the remaining live LucX gaps. |
| 3X-UI local stand | B2.6–7 [local one-shot refresh](../outbox.md#3x-ui-local) verified with real panel + disposable DB. Admin inventory and existing resync action. B2.8/B2.15 [isolated revocation](#8-3x-ui-adapter-research): `clients/bulkDel` hot-removes the user (new connections denied 0 s), then `restartXrayOnClientDisable` decides the sweep. **Decision: global sweep** (`true`, default) — revocation ends the target's active session via one delayed Xray restart; brief disruption of others accepted (auto-reconnect). `false` leaves sessions open on 3.12.0. On stock 3.13.0 the tested VLESS/TCP target closed without dropping the control; see §7. |
| `oidc.test.ts` | ✅ two signed issuers, missing JWKS, pause/resume; bad-signature case now rejected (§4.1 resolved) |
| Full Vitest | 1.7.0 snapshot: server 329/329, web 61/61; typecheck and builds passed. |
| `pnpm build` | ✅ **exit 0** (`tsc -p tsconfig.json`) |
| `docker build` / `compose` | ✅ `bash scripts/smoke-compose.sh --upgrade` re-run 2026-12-20: **SMOKE OK**, migrations **10/10**, legacy data preserved, runtime session policy, branding, IdP, link/unlink + veto, api uid 1000, restart stable |
| Web SPA | C2 complete locally: Edge 1360/375, [browser acceptance](../../README.md#c2-browser-acceptance-windows), real API, disposable PG, simulated issuer and panel. Admin follow-up: Edge built bundle + real local API, disposable PG and demo issuer passed; fixtures 360/1360; prior A checkpoint: `pnpm -r build` exit 0. Edge/Playwright: local OIDC, employee, RU/EN, dark mode, admin and logout; desktop 1360 and mobile 360, no page errors. |
| Panel modules | [ADR-0009](../adr/0009-panel-modules.md): login, monitoring, suspension scope, retry, devices, assignment, subscription, worker dispatch and UI registration. 3X-UI managed; swg read-only. Device modules require a worker handler. |
| Git | v1.7.0 published (tag v1.7.0, commit e9ae405) and deployed to Coolify; production confirms 1.7.0. |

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

### 4.4 Remaining deliverables and operational debt
- ~~§26 report~~ ✅ written: [REPORT-001.md](REPORT-001.md) (8-point format, stages 1–2).
- ~~Git commit~~ ✅ `89e7cea` (stage 2 drafts) + `bcdd767` (REVIEW-003 fixes), user-committed.
- Worker: managed 3X-UI has a separate opt-in worker for `suspend`, `provision` and `resync`. Real production job execution and lost-event recovery still need end-to-end staging.
- swgPanel/CSQTT: read-only legacy support exists; a scoped service API for new issuance and verified active revocation is still required.
- Operations: production-style backup/restore, rollback rehearsal, real IdP pairing and multi-panel failure testing remain acceptance gates.

---

## 5. Next steps (suggested order)

### Someday (not planned)


- Per-user traffic totals. Source: per-client `up`/`down` in 3X-UI/LucX (VLESS, AWG); CSQTT Native only from the member server `GET /api/clients` (LucX meters the CSQTT core as a whole). Counters are cumulative and vanish with a deleted or rotated key, so persist deltas; no retroactive history; missing data is not zero. Field semantics not verified on live servers. Limits/quotas are a separate, larger task.

- [x] **Done in 1.18.0 (footer link):** show a link to the project's GitHub repository (<https://github.com/mrB4el/The-One-VPN-portal>) on the portal pages, e.g. a footer visible on login, employee and admin views.

C first slice is implemented locally: [UI demo](../../README.md#local-ui-demo-git-bash--wsl), employee quotas/OS guides, admin navigation, [validated config export](../web-branding.md), C3 server-side branding, [C3.2 IdP controls](../multi-oidc.md) and [C3.3 web session limits](../environment.md#web-session-limit-c33). Real IdP staging and real device issuance remain the next acceptance step. Device keys and rotation are implemented; the remaining panel limitation is the 3X-UI global-sweep revocation mode, not local key creation.

B2.8 is resolved (2026-12-23): revocation uses **global sweep** — `clients/bulkDel` denies new connections immediately, then the panel's default `restartXrayOnClientDisable=true` ends the target's active session via one delayed Xray restart; the brief drop of other clients is accepted (auto-reconnect). `restartXrayOnClientDisable=false` remains an optional deny-only alternative. No built-in isolated termination exists; a panel fork is out of scope. Device issue/rotate/remove are wired. SWG still needs a scoped panel extension and isolated test deployment. Prioritise: (1) release the logout fix, (2) exercise two real IdPs with `linkOnly`, (3) run real 3X-UI E2E including block, lost worker result and recovery, (4) rehearse backup/restore and rollback, (5) agree and implement the swgPanel contract.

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

### 2027-01-02 — 1.21.0 compatibility
- Published `v1.21.0` (`856495b`); branch CI 53261570535 and tag CI 53262060438 green, all three registry manifests verified. Local server 480/480, web 97/97. Coolify upgraded from 1.20.1; unrelated settings unchanged.
- LucX x.y.z-lucx.N now selects the variant independently of test coverage. On untested builds discovery validates clients/list in addition to inventory. No write probe; worker ownership/target checks remain mandatory. Last tested .435 (isolated AWG and CSQTT client CRUD, not active session termination). No migration.
- Release manifest inspection retries after 5/10/20/40 seconds; fail after five unsuccessful attempts.

### 2026-12-31 — 1.20.1 partial bulk retry
- `retry-failed` returns `queued`, `skipped`, `failed`, `skippedIds`, `failedIds`; UI lists them. 200/201 boundary and injected database failure covered.
- Job history indexes not added: on 500k uniformly distributed synthetic rows the existing ones served panel/user/issue pages in at most 1.3 ms. Rare or old panel distributions were not measured.

### 2026-12-31 — 1.20.0 global queue console
- All-panel issue and delay counters, scoped filters, ID cursor and per-panel drill-down. Admin-only retry stays attempt-bound and limited to visible rows. No migrations. Server 480 and web 96 tests passed; typecheck/build passed.

### 2026-12-31 — 1.19.1 removal recovery
- Reproduced stale retry hints and a redundant remote probe after assignment changes. List and worker now check current targets; transactional checks remain mandatory. Focused tests passed including concurrent admin/worker recovery and a second refusal after a successful probe. No migrations. Added logical restore verification to stack CI.

### 2026-12-31 — 1.19.0 queue recovery
- Local: 477 server / 94 web tests, builds and typechecks passed. CI 52977001338 passed tests and smoke, but GHCR rejected db-init publication (blob unknown). Rebuild with the logical restore drill. `python scripts/smoke-restore.py` passed on two isolated PostgreSQL 16 containers: 15 migrations, damaged archive rollback, complete restore and job integrity. Production S3 restore still pending.
- Reproduced immediate retry eligibility and stale single retry acceptance. Added five-minute cooldown, recovery check timestamp, localized unsupported operation guidance, and attempt-bound UI retries. No schema change. Focused server and web regressions passed.

- **2026-12-25 — Portal roles**: Full server 335/335 (28 files, disposable PostgreSQL), web 64/64 (5 files, jsdom), workspace build passed. Compose --upgrade 13/13 migrations and healthy restart. Browser and production not tested.

- **2026-12-25 — Portal roles**: ADMIN-only POST /api/admin/users/:id/admin-rights and RU/EN confirmation in user details. Focused PostgreSQL test passed: stale and competing updates, role persistence, session invalidation, audit.

- **2026-12-25 — Portal roles**: RED: admin-rights POST absent (404); no grant button in detail. Added nullable User.adminBaseRole migration, existing table grants cover the column.

- **2026-12-25 — Portal roles**: Working tree on 482a05e: test local ADMIN grant/revoke separately from IdP role and eligibility. No production writes.

### 2026-12-25 — Adapter regression gates after 1.5.0 tag

- Both digest-pinned images passed `smoke-token.py --version <version>` with two running watchers, replacement, denial of the old token and recovery. Added both runs to CI. The same image selector drives both lifecycle tests, re-run successfully. No runtime changes.
- Disposable 3.13.0: REST MCP flag matched disabled and enabled states; monitor denied access to settings. Unit tests cover independently malformed flags. Full server: 319/319. Compose verified gateway version 1.5.0 and privileges before and after removing the XUI profile on the same disposable volume.

### 2026-12-25 — LucX-UI CSQTT and AmneziaWG 3.1

- LucX-UI support pinned to release 3.12.0-lucx.431 (88/90d251d). New optional protocol per panel on the 3xui adapter: CSQTT (URL) and AWG3.1 (downloadable .conf). Every panel keeps VLESS unless protocol selected. CSQTT requires CSQTT member API URL/key; uses member list and never public subscription fallback. AWG validates key match, AWG 3.1 fields, and stores encrypted file. Existing env/managed 3X-UI tokens unchanged; no migration.
- Live disposable LucX v3.12.0-lucx.431: status/guid, AWG3.1 inbound create, client add, subscription /awg?inboundId, private key match, deletion confirmed; CSQTT client list shape verified; member API not exercised on live panel. Unit/integration: 329 server + 61 web passed, typecheck/build passed. HTTP proxy/CSQTT sidecar and full tunnel connection untested.

### 2026-12-25 — Multiple 3X-UI connections through the portal

- ADMIN + CSRF registration, public HTTPS with address checks at connection time, encrypted targets and rotatable tokens in XuiToken; API and worker reload without per-profile env changes. One profile per panel, independent quotas. Existing env targets keep their binding. See both connecting-xui guides.
- RED: registration 404, missing UI, wrong profile selected, platform IP and API path accepted. GREEN: 326 server and 61 web tests, typecheck/build. Disposable 3.12.0 and 3.13.0: two TLS panels per run, test-only mapping of second hostname, admin registration, hot worker poll, same device name on both panels, first link unchanged. Docker Compose verified empty profile bootstrap and baseline grants on removal.
- Next: release separately. Live second-panel registration and actual tunnel connectivity not tested. No production changes for this feature.

### 2026-12-25 — First VPN issue (1.5.1)

- RED: eligible PROVISIONING accounts hit SUPERSEDED / STALE_INTENT before dispatch; owner cancellation returned 409. ACTIVE-only fixtures masked the issue.
- GREEN: require current group eligibility and USER role at each worker checkpoint. Activate in the same transaction as validated storage. Reveal and resync still require ACTIVE. First-attempt stale reservations without a remote handle can be cancelled by the owner and reserved again; no automatic replay or production DB edits.
- Verified nine lifecycle cases including denied, offline and stale; server 323/323 and web 60/60, typecheck, builds, disposable TLS lifecycle on 3.12.0 and 3.13.0 starting from PROVISIONING. The production dashboard subsequently showed active access and one issued VLESS device.

### 3.13.0 REST and MCP

2026-12-25 · Portal 1.5.0 candidate. [Upstream](https://github.com/MHSanaei/3x-ui/releases/tag/v3.13.0) `522ad1e4b1da642e3acb3c22af0e920b585ca5ce`. README: “This project is intended for personal use only. Please do not use it for illegal purposes or in a production environment.”

- Keep REST. The [MCP implementation](https://github.com/MHSanaei/3x-ui/blob/v3.13.0/internal/web/mcp/tools_clients.go) re-enters existing routes including `clients/bulkDel`. It does not replace ownership checks or job readback. The admin probe reads only two flags from the existing settings request. No MCP client, credentials or new permissions needed.
- Isolated `smoke-mcp.py`: default 404; monitor REST status 200 but MCP 403, invalid bearer 401; enabled admin catalog 44 tools, status GUID matched REST. Only status was called. Reproduce: `docker run --rm -i --network none --tmpfs /etc/x-ui -e XUI_INIT_WEB_BASE_PATH=/ --entrypoint python3 ghcr.io/mhsanaei/3x-ui:v3.13.0 - < infra/xui-local/smoke-mcp.py`.
- `python3 infra/xui-local/smoke-lifecycle.py --version 3.13.0` and `--version 3.12.0`: PASS with actual TLS subscriptions, injected HTTP routes, worker and disposable DB. Users, sessions and assignments seeded; no live IdP. Web 60 passed; server 316 passed; builds and typechecks passed.
- `smoke-revoke.py` (same Docker flags, `- false 3.13.0` or `- true 3.13.0`): stock Xray 26.12.22 VLESS/TCP, two pre-warmed streams. New connections denied immediately. Removed socket closed after 1.98 s in both modes (timeout alone is not closure). With restart off, control survived 35 s; on, control dropped at 22.74 s, one pending restart, reconnect OK. 3.12.0 off: both persisted. Do not extrapolate to other transports. No panel settings changed outside the fixture.

### 2026-12-24 — Real-panel device-lifecycle E2E (infra/xui-local)

- Added `infra/xui-local/smoke-lifecycle.py` + `lifecycle-check.mjs`: a disposable 3X-UI v3.12.0 panel (loopback TLS, no host ports) driven by the real worker. Covers provision, device removal, admin block (suspend), and both lost-result recoveries — a lost `clients/add` response (readback resolves inline, no duplicate) and a lost lease (stale RUNNING job re-claimed after a simulated crash; the already-written client is idempotently adopted).
- Run: `python3 infra/xui-local/smoke-lifecycle.py` (needs Docker Desktop).

### 2026-12-24 — v1.4.1 released and deployed
- Tag v1.4.1 (3fb06c5) published; three GHCR images 1.4.1 verified; GitHub Release created. Coolify IMAGE_TAG updated 1.4.0 → 1.4.1 and redeployed (healthz ok, served bundle updated). Release job made idempotent on re-run (db0a63a).

### 2026-12-24 — Logout runtime permissions and status refresh
- Fixed `POST /auth/logout` for the restricted runtime role. Session deletion no
  longer takes a `FOR UPDATE` lock that required `UPDATE` on the `Session` table;
  it holds the existing user-row lock, deletes by session and owner, and keeps
  exactly one `auth.logout` audit event. Merged to `develop` and `main` and
  included in release preparation for v1.4.1.
- Latest targeted verification: server typecheck, 168/168 unit tests and 15/15
  PostgreSQL session integration tests. The v1.4.0 full-release snapshot remains
  315/315 server and 57/57 web tests.
- Refreshed the implementation status: managed 3X-UI provisioning, worker and
  deletion are implemented; global-sweep revocation is the documented panel
  constraint. The remaining acceptance debt is real IdP/panel E2E, swgPanel
  write operations, and backup/restore rehearsal.

### 2026-12-23 — 1.4.0 released
- Panel probe reports the live revocation mode; revocation now uses global sweep (device removal ends the active session via the panel's Xray restart; brief disruption of others accepted). Web panel registry validates kinds and device modules require a worker handler; unknown job errors render as a safe label. No new migration from 1.3.0. Release tag v1.4.0; Coolify deployment pending.

### 2026-12-23 — Revocation isolation visible in the panel probe
- `XuiClient.revocationIsolation()` reads the panel's `restartXrayOnClientDisable` setting (best-effort, admin-scope); the **VPN panels → Check connection** probe now returns `revocationIsolation` and the editor renders isolated / global-restart / unreadable, so an operator sees whether removal is isolated before enabling device revocation.
- Removed the stale "withheld until selective live termination passes" wording; documented the `restartXrayOnClientDisable=false` requirement for isolated revocation in `docs/environment.md`.
- Disposable server 315/315, web 57/57, typecheck and builds passed. No schema change, deployment or release.

### 2026-12-23 — Panel UI registry and safe job errors (local)
- Shared web panel registry now uses a static validated factory; a reference provider renders its editor and warning through the common components without provider checks in shared pages. Duplicate kinds are refused.
- Fixed admin assignment and job tables rendering any unknown `lastError` as “Yes”; unknown codes now use the localized error label, provider mappings remain provider-owned.
- Device-enabled panel modules additionally require a `work` handler, preventing a module from enabling device management without any worker path.
- Disposable server 312/312, web 55/55, typecheck and builds passed. No schema change, deployment or release.

### 2026-12-23 — 1.3.0 released and deployed
- Commits 72efc43 and fb4f231 pushed; annotated v1.3.0, main fb4f231.
- CI 51314406304 success; three GHCR manifests 1.3.0 verified; GitHub Release published. Coolify IMAGE_TAG updated to 1.3.0 only; deployed and verified health, origin preflight and served v1.3.0. B2.8 unchanged.


### 2026-12-23 — Release candidate 1.3.0
- Aligned package versions, release workflow, changelog and Coolify image tag. No Compose, database migration or grant changes from 1.2.0.

### 2026-12-23 — Panel module boundaries (local)
- Shared assignment routes and UI registry, scoped legacy endpoints, worker dispatch with stale-kind checks. Subscription selection is separate from owner-only reveal. Legacy URL/QR preserved; file delivery tested with a reference module only.
- Disposable server 308/308, web 51/51, builds and typechecks passed. Browser C2 passed. Docker packaging check passed with worker and again without XUI. Real isolated 3X-UI 3.12.0 TLS token activation and rotation verified.
- No migration, release or production change. B2.8 remains blocked: token rotation does not prove selective termination of active traffic.

### 2026-12-23 — Retry and device policy (local)
- Resync retry selection and locked execution use the registered module. Disabled, unknown and rebound panel tests pass. Core retains user/group/version checks, concurrency and audit.
- /api/me/devices replaces the provider path in the SPA. Legacy alias scoped to its kind. Reject device modules without a durable per-device suspension policy. No migrations.
- Server 295/295 (disposable), web 50/50, both builds/typechecks, C2 including retry fixture passed. Next: isolate subscription listing and reveal, keeping explicit owner actions and credential binding.

### 2026-12-23 — Suspension routing (local)
- Durable scope from static manifest, independent of API/runtime secrets. Legacy assignment default. Shared keys preserve existing intents. Filter deviceId presence before lease acquisition, including expired leases. No schema change.
- Both workers previously consumed the wrong intent as FAILED. Mixed queue and repeat-block regression tests now pass. Wrong-scope jobs remain pending for their own worker, not proof of revocation. No change to active tunnel isolation.
- Disposable server 289/289, web 50/50, both builds/typechecks passed. Next: isolate resync retry eligibility and device lifecycle without relaxing policy checks.

### 2026-12-23 — Panel module boundary (local)
- Replaced unpublished vendor monitor URL with POST /api/admin/panels/monitor. Registry resolves instance capabilities; reference module and unknown-kind refusal tested. Login planners share the existing transaction. Architecture checks cover session, admin route, module registry and monitor UI.
- Disposable server 286/286, web 50/50, both builds and typechecks passed. C2 opened/stopped monitoring via real local API with fixture panel. No schema change. Next: outbox and suspension, preserving per-device vs assignment keys and refusal of unverified revocation.

### 2026-12-23 — 3X-UI monitoring (local)
- Overview: select one enabled managed panel, poll once a minute while visible. ADMIN, CSRF, strict rate limit, GUID/target binding. Last sync is the latest BackendUser.lastSyncedAt, not a worker heartbeat.
- Disposable 3.12.0 loopback echo: server/status, inbounds/list and POST clients/onlines worked; inbounds/onlines returned 404. Stats off gave zeros despite traffic. With Xray stats enabled, both recently active clients counted including a closed stream. Counts are not active tunnels.
- Server 280, web 50, typecheck/build passed. Vendor contract and portal tests separate; no production checks.

### 2026-12-23 — Admin overview (local)
- Admin starts on Overview; operators keep Users. Panel assignments are not live sessions. Independent reads for panels, three jobs and five events. No schema changes.
- Web typecheck, 49 tests, disposable C2 and Edge at 320/375/390/1360 px in both themes passed. Not deployed.

- 2026-12-23 — Admin UI follow-up: refreshed table rows, form controls and XUI editor. Web 48/48, workspace build, disposable C2 and Edge (320/375/390/1360, both themes, users/panels/branding) passed. C2 previously expected two suspensions for one issued device: now checks both disabled assignments and the one pending job by device, assignment and version. No worker dispatch. Next: review before release.
- 2026-12-23 — v1.2.0 released (tag CI 51237823513); verified three manifests, main, Coolify config unchanged except IMAGE_TAG, public footer, health and CORS preflight.

- 2026-12-23 — 1.2.0 release candidate: UI CI 51235735085 passed. Aligned package versions, release workflow, upgrade instructions and changelog. Additive XuiToken table; preserve pgdata and keys.

- 2026-12-23 — v1.1.2: tag CI 51115976947, three GHCR manifests and release verified; main 340a04d CI 51234443043 passed. Coolify IMAGE_TAG only, footer 1.1.2 and healthz 200 ok.
- 2026-12-23 — 1.2.0 UI: system type, grouped navigation, login disclosure, platform picker inspired by [Open UI](https://github.com/21ar/open-ui/blob/main/guides/shots/0342/DESIGN.md). Built workspace, web 48/48; disposable Edge demo 320/375/390/1360 px, keyboard, touch, reduced motion, selected hover and page overflow checked. Not deployed. Next: release gates for 1.2.0.

- 2026-12-22 — Token race and multi-worker checks: concurrent same-revision saves while first probe is delayed yield one 200 and one 409; two concurrent watcher loops in one Node process with separate Prisma clients on the same PostgreSQL pick up the rotated token without restart, and both evict on corrupt row and recover. Real 3X-UI 3.12.0 TLS stand passed (activation, rotation, degraded, recovery). Multi-process caveat: each process refreshes on its own 2 s worker cycle or a read/timer; a stale read can install an older token briefly until the next refresh. Server 280/280, web 48/48, typecheck, builds, Coolify smoke passed. Next: finalize 1.2.0 release.

- 2026-12-22 — Review follow-up: reproduced stale admin probe and HTTP 500 after a committed token write. Refresh before probe/enable; return revision and `activationPending` if readback cannot confirm activation. UI directs admins to refresh instead of resubmitting. Server 280/280, web 48/48, typecheck, builds and isolated TLS rotation passed. No live provisioning claims. Next: concurrent rotations and multi-worker delivery checks.

- 2026-12-22 — Local profile isolation: reproduced catalog 500 on a corrupt row. Now only the affected target is unavailable, including on startup; no credential overwrite or outbound probe for that target. Healthy sibling rotation and recovery tested with mocked panels, disposable PostgreSQL. Real single-panel TLS smoke passed after updating the degraded catalog check. Server 280/280, web 48/48, typecheck and builds passed. No release.

- 2026-12-22 — `f7f0891` pushed. Run `python3 infra/xui-local/smoke-token.py` with local Docker: fresh loopback-only PG + 3X-UI 3.12.0, ephemeral trusted TLS, built API via Fastify injection and separate watcher config. Verified activation, rejected replacement, upstream rotation, old token denial, watcher inventory with new token, audit and reload. Corrupt-row test failed first on stale API credentials, then on watcher exit. Fixed both; managed profiles are evicted together on failed refresh and restored on valid reread without restart. Startup still requires a valid snapshot. Live smoke, server 280/280, typecheck and server build passed. Automatic cleanup. No VPN jobs dispatched. Next: isolate failure per profile and test mixed targets.

- 2026-12-22 — Pushed `f88bf27` to develop; CI 51073558824 passed. Local next slice: opt-in HTTPS targets, verified encrypted token activation/rotation with CSRF, revision checks and audit. API and managed worker reload credentials. Migration `20261222140000_xui_token`; upgrade 12/12, runtime DML and same-volume grant removal passed. Mocked panel only. Next: verify live worker pickup and token replacement on an isolated panel before release. No production changes.

- 2026-12-22 — 1.2.0: reproduced hidden pre-OIDC probe and missing inventory metadata. Split read-only diagnostics from access configuration. Focused API test and web 46/46 green after explicit inbound replacement; typecheck passed.
- 2026-12-22 — Offline rename: guarded POST `/api/admin/xui/rename`, audit and editor-only revision (no migration). A failed regression test showed that rotating the policy revision invalidated worker intents. Kept the policy revision stable. Isolated the integration fixture from the existing HTTP suite's profile. Full tests and Docker smoke passed; upstream panel responses are mocked. Next: operator-approved connection onboarding and token rotation. No release or production change.

- **2026-12-22 — 1.1.2 local checkpoint**: brand contrast auto-fix, build version, local admin password change with CSRF, current password, audit and session revocation. Tested old login proof after rotation, Docker runtime grants, relogin and same-volume redeploy. No migration. No production change. Next: release decision, then 1.2.0 panel management and diagnostics.

- **2026-12-21 — 1.1.0**: local admin with one-time scrypt bootstrap, optional OIDC editor, encrypted client secret, env precedence. Restart API and worker together. Disposable PostgreSQL 278/278, web 42/42, typecheck/build, standalone Coolify smoke and legacy upgrade passed. No live IdP used.

- **2026-12-21 — 1.0.2**: Coolify SQL bind-mount regression reproduced by the no-host-files assertion. Dedicated db-init image and packaged server grants; same-volume redeploy and permission checks passed from a Compose-only directory, server 276/276, web 41/41, typecheck and build passed. Keep pgdata. Live Coolify not exercised.

- **2026-12-21 — Coolify origin**: API, CORS and worker default to `SERVICE_URL_WEB_8080`. Compose smoke failed before the change, then passed with absent, empty and explicit `PUBLIC_URL` plus full disposable stack. No live Coolify deployment.

- **2026-12-21 — Tag CI**: run 50727312229 exposed a concurrent OIDC confirmation assertion. A loser after session revocation returns 401 SESSION_EXPIRED; after guard but without proof it returns 403 FORBIDDEN. Test verifies one success, one link, one audit, consumed proof, revoked sessions and rejected replay. No production changes. Local server 276/276, focused 2/2 and typecheck passed.

- **2026-12-21 — Release review**: reproduced a terminal issue leaving a reserved slot with a possible remote client. Allow owner cleanup via verified removal, not local deletion. Regression now passes. Final local checks: server 276/276, web 41/41, typecheck, build and Coolify smoke passed.

- **2026-12-21 — 1.0.1**: persist the revocation handle before add, defer removal while its provision lease is live. Owner POST `/api/me/xui-devices/:id/{remove,rotate}` invalidates disclosure immediately; release capacity or enqueue a new device only after confirmed absence. RU/EN confirmation, metadata polling. Disposable PostgreSQL + simulated panel: 275 server tests, 41 web tests, workspace typecheck/build, Compose upgrade and Coolify smoke passed. Separate isolated real 3X-UI 3.12.0 `smoke-delete.py`: old credential denied, replacement connected; control stream lost after 25.02 s, one restart. Isolation gate FAILED. Real IdP and full portal-to-panel staging still pending. Test expiry/recovery of a stalled external write beyond the 60 s lease before relying on that failure mode.

- **2026-12-20 — Per-device issuance**: reproduced the second-device uniqueness failure and cancellation during `clients/add`. New issues use `xui-device:<id>`; no migration of existing rows. Cancellation supersedes unclaimed jobs atomically and returns 409 once attempted. Tested two distinct subscriptions and both deletions after block (mock 3X-UI, disposable PostgreSQL). Server 272/272; typecheck, workspace build and Coolify smoke passed. Next: handle admin block while remote add is in flight, then individual issued-device removal and rotation. No real tunnel test in this step.

- **2026-12-20 — Coolify stack**: web:8080 is the public nginx gateway. CI builds web/server after stack smoke. Local smoke reproduced PostgreSQL 42501 then passed with optional managed grants, tested runtime Prisma writes, protected privileges, routing, worker startup and baseline restoration. No real IdP or panel contacted. Multi-device collision and user cancellation addressed above; live revocation still needs verification. See `docs/coolify.md`.

- **2026-12-20 — Account**: refresh access and devices when a requested subscription becomes available. Check metadata every 5 s, up to 12 attempts per watch; manual refresh on timeout/error. jsdom regression reproduced then passed with simulated responses; server suite ran against disposable PostgreSQL. Next: verify separate XUI worker and runtime DB grants on the deployment stack.

- **2026-12-20 — SHA-256 + release docs**: added `GIT_DEFAULT_HASH: sha256` to the CI workflow so `actions/checkout` resolves 64-hex OIDs (the repo uses SHA-256 object format); documented it in README and added `CHANGELOG.md` (Keep a Changelog) with the `[1.0.0]` entry.

- **2026-12-20 — CI/CD**: added `.github/workflows/ci.yml` — typecheck, server unit + web + integration tests (disposable PostgreSQL service) on every push/PR; on push to main/develop/`v*` builds `apps/server/Dockerfile` and publishes to `ghcr.io/mrb4el/the-one-vpn-portal` (GITHUB_TOKEN, no secret). Verified the image builds locally with the current tree. README documents the image tags.

- **2026-12-20 — C1 account UI**: fixed the per-device reveal path — `subscriptions.ts` snapshot no longer requires `BackendUser.externalResourceId` (the client email now lives on `VpnDevice.backendResourceId`), and `runXuiProvision` marks the issued device with `policy: default-employee` so it leaves the slot state. Provision integration test now also asserts `/api/me/subscriptions` lists the device as available and `/api/me/subscriptions/:id/reveal` returns the link. Server 272/272, web 40/40, build passed.

- **2026-12-20 — C1 issue half**: `runXuiProvision` issues a device client (`ensureVless` → store `VpnDevice.backendResourceId`+`confirmedStatus=enabled` → `sealSubscription` → `storeVlessSubscription`). `enqueueAssignment` no longer enqueues `provision`; `POST /api/me/xui-devices` enqueues a per-device `provision`. `storeVlessSubscription` no longer requires `BackendUser.externalResourceId`. Server 272/272, web 40/40, typecheck + workspace build passed. Device listing UI and key fetch for the employee remain.

- **2026-12-20 — C1 revocation half**: client identity moved to the device (`vlessIdentity` anchored on `VpnDevice.id`; `VlessAssignment.assignmentId`→`deviceId`; `SubscriptionOptions` gained `assignmentId`). `enqueueSuspensions` and `planXui` now enqueue per-device suspend for 3X-UI (one client per device) while swgPanel keeps per-assignment. `runXuiRemoval` deletes the device client and marks `VpnDevice.confirmedStatus=disabled`. Provision/issue remains gated (`checkProvision` UNSUPPORTED). Full server 271/271, workspace build passed.

- **2026-12-20 — ADR-0008 wiring**: `runXuiRemoval` worker (managed 3X-UI) revokes by deleting the client via `XuiClient.deleteClient`, verifying absence by readback; a missing `externalResourceId` (Strict never provisioned) is idempotent DONE, not FAILED. `runManagedOnce` now routes suspend through deletion instead of `UNSUPPORTED`; `checkProvision` stays gated. Integration test drives a stateful panel mock and asserts the `clients/bulkDel` payload and `confirmedStatus=disabled`. Full server 271/271, workspace build passed.

- **2026-12-20 — B2.14/A (ADR-0008)**: Decision recorded — managed 3X-UI revokes by client deletion with an admin-scope token (fork out of scope). Added `XuiClient.deleteClient` (`clients/bulkDel` + readback-verified absence, idempotent, resolves lost responses by re-read) and 5 unit tests. Unit suite 133/133, server typecheck clean. Worker wiring (suspend→delete, drop the `XUI_REVOCATION_UNVERIFIED` gate for the delete path) and C1 device lifecycle are the next slices.

- **2026-12-20 — B2.14**: New `infra/xui-local/smoke-delete.py` measured add/delete on 3.12.0. Add does not restart Xray; `clients/bulkDel` terminates the removed client's active stream ~1 s and denies reconnect, old subscription dies; the panel still fires one delayed `pending_restart` (~25 s) that briefly drops others (auto-reconnect). node-sync scope cannot delete (`del/:email` 404, `bulkDel` 403) — deletion needs admin scope.

- **2026-12-20 — C3.3**: connected jsdom host restored native submit; focused test and full web 40/40 passed. Edge index-BTxOmasz.js on disposable local demo, real API, 1360/375: C3.1–3 passed, including mobile limit confirmation, reload and reset, no console/page errors. Updated operator docs. No staging access or live DB changes.

- **2026-12-20 — C3.3**: full server 265/265; Compose --upgrade SMOKE OK, 10/10 migrations and runtime SessionPolicy permissions verified. Workspace build passed. Testing submit with a connected DOM host and Edge.

- **2026-12-20 — C3.3**: focused PostgreSQL test GREEN and server typecheck passed. SessionPolicy singleton, serialized issuance, ADMIN/CSRF, revision conflict, reset and audit. Migration 20261220125447_session_policy.

- **2026-12-20 — C3.3**: RED /api/admin/security returns 404, security tab absent. Scope: optional cap for new web sessions, never extend server TTL or alter existing sessions.

- **2026-12-20 — C3.2**: GREEN after explicit runtime grants and ownership updates. Compose --upgrade SMOKE OK (9/9 migrations, branding and IdP writes, permission denials, legacy data, restart). Server 264/264, web 39/39, typecheck and workspace build passed. Edge index-DboqbUvM.js (1360/375, disposable demo): branding regression, mobile protected default, label change and login after logout verified without console errors. Updated operator docs. Real Authentik/Entra staging pending. Next: C3.3 security settings.

- **2026-12-20 — C3.2**: API 264/264, web 39/39; upgrade smoke RED HTTP 500 on /api/providers under portal_runtime. Explicit grants omitted ProviderPreference and PortalBrand.

- **2026-12-20 — C3.2**: Focused API 2/2 on two signed loopback issuers, typecheck clean. Added migration 20261220123507_provider_preference. Missing JWKS rejects discovery before redirect, protected logins stay open, existing sessions unchanged.

- **2026-12-20 — C3.2**: RED: discovery without jwks_uri still began a flow, ADMIN IdP route 404, missing provider tab. Scope: labels and pause of new secondary-provider logins only; no runtime trust edits.

- **2026-12-20 — C3.1**: Final Edge smoke [script](../../scripts/smoke-c3.py) on index-D1QzVcRB.js (1360/375, demo issuer, real local API, disposable PG): localized PNG pickers, preview, publication, reload, independent removal, reset confirmation and file fallback passed. No page/console errors. Full server 263/263, web 38/38, workspace build passed. No migration, runtime dependencies or new settings. Next C3.2: isolate IdP configuration from public branding and keep secrets server-side.

- **2026-12-20 — C3.1**: GREEN: ADMIN can preview bounded PNG logo and favicon, publish canonical RGBA with text and colors in one CAS. Draft uses loaded revision only; confirmation before reset. Focused API 2/2, UI 3/3, workspace build passed.

- **2026-12-20 — C3.1**: RED: server rejects bounded assets, editor accepts writes without a loaded revision and submits the latest revision over stale drafts, losing edited links.

- **2026-12-20 — C2 complete**: [Queue policy](../outbox.md), [assignment](../environment.md#managed-3x-ui-profiles-strict), [Edge smoke](../../scripts/smoke-c2.py). Final demo build index-Bw5ehmIv.js; 1360/375 passed assignment, two-user sync, retry, block, unblock and audit, no console/page errors. Old cookie 401 after both operations, two suspend jobs, zero resumes. Disposable DB fixtures supply second employee and failed resync; actual worker exhaustion tested separately in HTTP integration. Full server 262/262, web 37/37, workspace build passed. No migrations or runtime settings for C2. No live IdP/panel test. B2.8 remains blocked. Next independent work: C3 assets.

- **2026-12-20 — C2.5**: Edge 1360/375 smoke passed on fresh demo DB after ACTIVE fixture, external fonts and demo favicon. Screenshot review caught split words in desktop status and action cells.

- **2026-12-20 — C2.5**: Full server 262/262 and web 37/37. Edge RED: fixture remained PROVISIONING (correct retry refusal), Vite inlined small font blocked by CSP, missing demo favicon.

- **2026-12-20 — C2.4**: GREEN: verified five transient worker failures, one concurrent successor, no counter reset. ADMIN confirmation + sanitized queue hints. Focused API/UI and build passed.

- **2026-12-20 — C2.4**: RED: job retry returned 404; queue missing attempt limit. Restrict explicit retry to exhausted transient managed 3X-UI refresh failures.

- **2026-12-20 — C2.3**: GREEN: versioned employee-only hold changes, session revocation, no automatic retry/resume. Self-block rejected. Focused server 1/1, web bulk 5/5, workspace build passed.

- **2026-12-20 — C2.3**: RED: self-block returned 200 and batch hold controls absent. Require employee targets and revision checks for bulk writes.

- **2026-12-20 — C2.2**: ADMIN-only GET/POST `/api/admin/xui/assignments/:userId` and RU/EN user detail picker. Revalidate primary policy, group, enabled pinned profile, revision and absence of any assignment. Reuse login intent + audit transaction. Concurrent requests: 200/409, one job and one admin audit. Strict worker UNSUPPORTED, no panel calls after setup. Focused server and web GREEN; full server 260/260 on disposable PG, web 35/35 jsdom, `pnpm -r build` passed. No live IdP or browser E2E. No migration or env change. Next: C2.3 bulk block/unblock with safeguards against self-lockout and duplicate side effects.

- **2026-12-20 — C2.2**: RED: explicit assignment endpoint 404 on disposable PostgreSQL; ADMIN user detail lacks assignment action.

- **2026-12-20 — C2**: Bulk resync for existing enabled assignments, RU/EN. Current page only; review IDs and names, sequential POST per user, stop on 401/403/429. Manual retry only for uncertain/transient responses with original in-memory key; skipped users require new selection. No new endpoint, migration or worker change. Web 34/34 (jsdom, mocked fetch), workspace build passed. No live API/browser or backend suite rerun. Next: define explicit assignment under existing provider/group and Strict constraints.

- **2026-12-20 — C2**: RED: incomplete HTTP 200 discarded the resync key. Validate count and replay before clearing it. Corrected test URL comparison to use pathname.

- **2026-12-20 — C2**: Selection, explicit confirmation, partial results and manual retry GREEN (session suite 17/17).

- **2026-12-20 — C2**: Bulk resync RED: 0/3 row selectors. Reuse per-user receipts; no new assignments, worker retries or automatic writes.

- **2026-12-18 — C**: Added strict projection, ADMIN + CSRF writes, revision CAS and transactional audit. SPA RED still returns file instead of published values.

- **2026-12-18 — C**: Branding API RED 404. Added singleton migration with monotonic revision; no data changes to existing tables.

- **2026-12-18 — C**: C3 server-side branding publication implemented: `PortalBrand` singleton with optimistic revision CAS, public `GET /api/branding`, ADMIN-only `POST /api/admin/branding` with CSRF + strict rate limit + audited writes (`branding.publish`/`branding.reset`), versioned reset, conflict detection. Server 259/259, web 30/30, workspace build exit 0. Git index unchanged.

- **2026-12-18 — C**: Full web 28/28; workspace build passed. Final demo bundle index-I7JEe84e.js: verified admin/employee and both preview palettes after restart. Git index unchanged. Server 258/258 is from B2, not rerun here. Demo runs only on 127.0.0.1:5188 with fake identity/panel and disposable PostgreSQL.

- **2026-12-18 — C**: Preview RED one occurrence instead of two → both palettes now show all entered translations. Clarified pending state. Confirmed demo cleanup on SIGTERM.

- **2026-12-18 — C**: DEMO on loopback + disposable DB: tested employee 375px reserve/cancel, Android guide; admin audit/settings 375px, export 1400px. Preview incorrectly ties note language to display mode; regression test added.

- **2026-12-18 — C**: C1–3 focused 4/4 GREEN, workspace build OK. No repeatable demo launcher on disk; adapt verified temporary fixture outside production entry points.

- **2026-12-18 — C**: C2 focused GREEN. C3 RED missing notes and settings → ADMIN-only preview/export via existing public config validator. No server writes.

- **2026-12-18 — C**: C1 focused GREEN. C2 RED no active sidebar → implemented responsive navigation and search/failure filter over recent audit rows only.

- **2026-12-18 — C**: C1 RED missing quota → added quota, five setup paths, feedback and explicit issued-device count.

- **2026-12-18 — C**: Started from staged B2 work on cc03da8. C1 test: per-platform setup and quota, no secret in pending state.

- **2026-12-18 — B2.9–13**: `cc03da8` + working tree. Full server 258/258, web 24/24, server typecheck and workspace build exit 0. Real loopback panel with compiled Fastify admin probe: HTTP 200, no enabled VLESS inbounds. Separate temporary PostgreSQL fixture (not a real inbound), two session issuances → one job; compiled `--watch-managed` returned UNSUPPORTED, zero devices, SIGTERM exit 0. HTTP tests use a fake OIDC service. No live IdP → new subscription → VPN acceptance: blocked by §8. No migration. See [operator guide](../outbox.md#managed-3x-ui).

- **2026-12-18 — B2.9–13**: RED watchManaged missing; added --watch-managed with shutdown between jobs. SPA slot test GREEN after triggering refresh of mounted fixture. Isolated 3.12.0 live test FAILED again: 32 denials, both streams lost at 28.03 s on Xray restart PID 41 → 96; old UUID retained.

- **2026-12-18 — B2.9–13**: RED login missing assignment → GREEN 2/2 focused HTTP tests, including competing reservations, CSRF, cross-owner cancellation, strict provision and block. Worker loop check next.

- **2026-12-18 — B2.9–13**: RED login missing assignment and missing device UI. Added strict planning under login lock, versioned assignment gate and local-only device slots. Unsupported activation has no remote effect.

- **2026-12-18 — B2.9–13**: B2.9 focused API + web tests GREEN. Profile selection pins secrets, address and trusted subscription base outside browser. Strict assignment and device limits under test.

- **2026-12-18 — B2.9–13**: Baseline cc03da8. RED: management API missing (404 instead of 403); SPA missing profile selection. Strict only; do not introduce a browser-controlled capability override.

- **2026-12-18 — B2.6–8**: Regression 253/253 server (23 files), web 22/22, server typecheck and workspace build passed. No schema change. Operator instructions in environment.md and outbox.md. Live selective revoke remains a separate failing acceptance test.

- **2026-12-18 — B2.6–8**: Compiled worker live on disposable PostgreSQL + loopback 3.12.0 + temporary HTTPS relay: missing identity correctly SUPERSEDED without fetching. With a standalone OIDC identity and allowed group, fixture client + resync → CLI DONE, expected sub path HTTP 200, v2 decrypted with exact binding. Fixture removed, zero inbounds; disposable database stopped. No real IdP or production credentials.

- **2026-12-18 — B2.6–8**: Web 22/22 GREEN. Local runner guard RED (foreign backend accepted) → pinned loopback and credential ref; typecheck/workspace build OK, CLI without --local-once exits 1. Isolation rerun FAILED: 32 reconnect denials, then both existing streams lost together at 28.03 s (Xray PID 39 → 98), old subscription retains UUID. No automatic suspension.

- **2026-12-18 — B2.6–8**: Focused disposable PostgreSQL GREEN 3/3 including concurrent claim/block. Added explicit groupBy order for Prisma typecheck. Inventory UI with RU/EN limitation notice added; full checks pending.

- **2026-12-18 — B2.6–8**: RED: 3 backend failures (false DONE with injected proof, no refresh, missing inventory); SPA missing VPN panels tab.

- **2026-12-18 — B2.5**: 250/250 server tests in 23 files, typecheck/build passed, compiled adapter repeated suspend/resume and cleaned up. Independent Xray acceptance test exited 1: a pending clients_removed restart interrupted both existing connections. Keep this release out of automatic dispatch.

- **2026-12-18 — B2.5**: 30 s run failed control-stream continuity. Upstream restart check every 30 s. Add a full baseline period before suspension, record lifecycle and compare both streams; do not infer selective termination.

- **2026-12-18 — B2.5**: First network-none smoke: control stayed connected, fresh subject denied, existing subject still echoed and old link included UUID after 3 s. Repeat with a 30 s observation window.

- **2026-12-18 — B2.5**: Isolated echo RED: first client used host:port as rewriteAddress, then Xray default final rule blocked loopback. Debug logs confirmed both. Dedicated network-none template permits only the local echo destination; ordinary stand unchanged.

- **2026-12-18 — B2.5**: 37/37 focused GREEN, typecheck/build passed. Cancellation before and during inventory, lost ACK, rejected/partial mutation and mismatched identity covered. Next: isolated network-none Xray echo test.

- **2026-12-18 — B2.5**: Negative tests RED 2/36: transport loss not reconciled and cancelled resume still wrote. Require abort propagation to all reads/writes; no guarantee of rolling back a dispatched mutation.

- **2026-12-18 — B2.5**: Stand: suspend/resume both observed on client and clientStats. Old subscription returned HTTP 200 and same UUID even while disabled. Xray listener lagged panel state. Cleaned up. Test data plane in a separate network-none fixture.

- **2026-12-18 — B2.5**: RED missing state method → 30/30 GREEN. Credentials checked before and after updates; return panelEnabled only. Next: live subscription behavior, negative cases and lost ACK.

- **2026-12-18 — B2.5**: 3.12.0 update accepts partial JSON; mutations may partially apply. Require unique credentials, pinned panel and inbound, explicit resume and independent readback. Panel state is not tunnel proof.

- **2026-12-18 — B2.4**: Full server 242/242 (22 files, disposable PostgreSQL), web 22/22 (4 files), typecheck and workspace build passed. No live IdP or tunnel test.

- **2026-12-18 — B2.4**: Live compiled adapter: temporary loopback HTTPS relay → real 3X-UI sub-server. Matched exact path and UUID, no Authorization/cookies, sealed and decrypted v2. Test client, inbound, relay and ephemeral TLS key cleaned up.

- **2026-12-18 — B2.4**: Focused PostgreSQL GREEN: v2 stored and revealed; wrong owner, missing CSRF, transplanted ciphertext and stale write rejected. Stale revision cannot decrypt. No migration.

- **2026-12-18 — B2.4**: Disposable PostgreSQL integration RED: storeVlessSubscription NOT_IMPLEMENTED. Require authenticated ciphertext, confirmed assignment revision and CSRF-protected reveal; preserve CSQTT v1.

- **2026-12-18 — B2.4**: 2/29 RED → 29/29 GREEN: refuse reuse of derivation key, re-check assignment after subscription fetch. Next: guarded write and reveal under versioned binding.

- **2026-12-18 — B2.4**: Unit RED NOT_IMPLEMENTED → 26/26 GREEN: read-only ownership check, dedicated fetch and v2 encrypted URL. Next: reject key reuse and changed bindings, verify owner reveal against Postgres.

- **2026-12-18 — B2.4**: Live stand: /sub/ returned 404; operator-configured randomized subPath on unpublished 2096 returned base64 text/plain with one matching VLESS UUID. Client and inbound removed. Require a dedicated HTTPS subscription base, no panel token forwarding.

- **2026-12-18 — B2.3**: Final focused 25/25, full server 237/237 in 22 files (disposable PostgreSQL, exit 0), server typecheck/build passed. Repeated live lost-response test and cleanup on final build.

- **2026-12-18 — B2.3**: Mutable assignment RED 1/25: input edited during I/O changed target. Snapshot before validation. Separate test checks deterministic retries and distinct assignment credentials.

- **2026-12-18 — B2.3**: Compiled client on 3.12.0: accepted add response discarded; readback and replay returned same reference, wrong key conflicted. One POST, one client independently verified, client removed before inbound. No active-session proof.

- **2026-12-18 — B2.3**: 23/23 focused GREEN; server typecheck and build passed. Next: drop a real successful response before the adapter consumes it, verify via independent GET.

- **2026-12-18 — B2.3**: Negative RED 4/23: lost response, conflicting ownership, duplicate binding and remote target. Do not retry POST inside the call.

- **2026-12-18 — B2.3**: RED NOT_IMPLEMENTED → 17/17 GREEN for pinned VLESS creation and verified replay across client instances. Next: ownership conflicts and ambiguous writes.

- **2026-12-18 — B2.3**: Live node-sync: identical VLESS add twice kept one client, mismatched subId refused, original fields unchanged. Probe client removed. Scope: internal single-inbound adapter only; require pinned panel and stable assignment.

- **2026-12-18 — B2.2**: After Docker restart, compiled CLI matched exactly five fields for a disabled VLESS inbound, then [] after cleanup. Status 3.12.0. Full server rerun exit 0: 228/228 in 21 files, including 16 XUI tests. No worker or schema changes.

- **2026-12-18 — B2.2**: 16/16 focused GREEN, tsc and build passed. Docker Desktop update interrupted the PostgreSQL launcher and live retest before fixture creation. Rerun both.

- **2026-12-18 — B2.2**: Live stand omitted local nodeId (Go omitempty); fixture cleaned up. RED 1/16 XUI_RESPONSE. Earlier full run is not the final revision.

- **2026-12-18 — B2.2**: GREEN 15/15: empty vs missing, version gate, whole-list rejection, duplicate IDs and independent 1 MiB inventory cap. Next verify compiled CLI on disposable inbound.

- **2026-12-18 — B2.2**: RED 2/15: duplicate ID accepted, legitimate inventory above 64 KiB rejected. CLI ignored --inbounds.

- **2026-12-18 — B2.2**: Projection RED NOT_IMPLEMENTED → GREEN 11/11. Shared authenticated transport and version gate; test remote and disabled rows.

- **2026-12-18 — B2.2**: Operator inventory only. OpenAPI inbounds/list embeds client secrets; project five fields and preserve disabled state, never infer eligibility.

- **2026-12-18 — B2.1**: Full server regression on `33137e6` + working tree: `bash scripts/test-wsl.sh` exit 0, 222/222 in 21 files. Server typecheck/build OK. Built CLI: 3.12.0 on stand; invalid token → XUI_AUTH, exit 1.

- **2026-12-18 — B2.1**: 10/10 unit tests GREEN, server build passed. CLI absent; next verify built command on local panel.

- **2026-12-18 — B2.1**: Negative contract RED: 9 failed, 1 passed. Transport errors exposed raw messages and HTTP failures could be accepted as success.

- **2026-12-18 — B2.1**: Status probe RED NOT_IMPLEMENTED → GREEN: prefixed GET, Bearer, sanitized output. Next: reject unsafe transport and incompatible responses.

- **2026-12-18 — B2.1**: Fixed stand ignores, rotated credentials, removed leftover smoke client and admin tokens. Login/logout verified; only node-sync remains. GET server/status returns panelVersion; getXrayVersion denied.

- **2026-12-17 — B2 prep / 3X-UI stand**: isolated local 3X-UI v3.12.0 stand up (`infra/xui-local/`), API CRUD smoke passed, `node-sync` scope contract verified; findings in §8.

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

---

## 8. 3X-UI adapter research

Local only: `infra/xui-local/docker-compose.yml`, v3.12.0 (`0ed4e03`), SQLite, HTTP on
`127.0.0.1:2053`. No Xray or subscription ports published. Upstream README:
> This project is intended for personal use only. Please do not use it for illegal purposes or in a production environment.

From repo root in WSL (Node 22, provisioned stand):

```sh
pnpm --filter server build
node --env-file=infra/xui-local/.credentials.local apps/server/dist/cli/xui-health.js http://127.0.0.1:2053
```

Operator-only read probe. Elsewhere require HTTPS including any panel prefix and inject
`XUI_TOKEN` through the operator environment. Do not copy the admin password into the portal.
GET `panel/api/server/status` follows upstream `docs/public/openapi.json` operation
`get_panel_api_server_status`. Require HTTP 200, JSON, `success:true` and `obj.panelVersion`
exactly `3.12.0`. Return the version only. No redirects, 5 s timeout, 64 KiB body limit.
Append `--inbounds` to check the version then GET `panel/api/inbounds/list` (1 MiB
per inventory, same timeout per request). Returns only `id`, `nodeId` (absent → null),
`enable`, `protocol`, `port`. Disabled rows remain visible. Missing list, duplicate ids,
unknown protocols or invalid rows reject the entire inventory. Never log the raw response:
it contains client stats and credentials. Node identifiers are panel-local; this does not
discover unassigned nodes or imply protocol support for provisioning.
The probe does not assert Xray readiness, token scope, issuance or revocation.

- Verified with node-sync: server/status and inbounds/list 200; clients/list,
  server/getXrayVersion and setting/apiTokens 403; revoked token 401. CLI reports XUI_AUTH
  for invalid token. Admin login/logout checked separately with CSRF; only node-sync remains.
- Prior smoke: VLESS inbound add/list/delete; clients add/update/delete and onlines;
  bulkDisable denied. HTTP inbound rejected under node-sync; socks failed validation.
  Other protocols not established. HTTP 200 may contain success:false.
- Deleting the inbound left an orphan client. Explicitly removed the smoke client;
  verified zero clients before revoking temporary admin access and zero inbounds afterwards.
  Do not use online/IP lists as proof of ownership or revocation.
- CLI rotation: use `-getApiToken=true -tokenName=portal-dev -tokenScope=node-sync`;
  positional `true` ignores subsequent flags. Verify scope and Git ignores on provisioning.
  Local reset destroys SQLite data and invalidates the credentials file; re-provision both.
- Initial probe only. Later worker and tunnel evidence below and in §7; no production registration.

### B2.3 — internal provisioning only

`XuiClient.ensureVless({ panelGuid, assignmentId, inboundId }, key)` is not exposed by
CLI, HTTP or worker. Use an immutable `BackendUser.id`, trusted pinned panel GUID and
one enabled local VLESS inbound on a dedicated panel. The separate random 32-byte key
(lowercase hex) must be durable before first use; never reuse API tokens or encryption keys.
No runtime secret wiring yet. Keep the key stable; rotation needs explicit reconciliation.
The public reference is a deterministic alias, not proof of ownership. HMAC-derived UUID
and subId are secrets. Return only `externalResourceId` after verifying a unique enabled
binding and both credentials. Wrong panel, duplicate or conflicting rows, disabled clients,
extra bindings and malformed inventories fail closed. No auto-enable or automatic deletion.

One POST at most per invocation. On transport loss inspect again, never trust an ACK alone.
The stand test dropped an accepted POST response and replayed from a fresh adapter:
one POST, one client, mismatched key rejected. This is not a distributed lock. Before
production, serialize assignment writes, fence stale jobs, prevent assignment reuse and
verify policy again. Inventory only sees attached clients; orphan handling, concurrent
writers and mixed-protocol panels remain unverified. See B2.5 below for revocation limits.

### B2.4 — subscription boundary

`sealSubscription` verifies the same active binding before and after a separate HTTPS GET
(no Bearer, cookies or redirects). Only canonical base64 text/plain up to 16 KiB with one
VLESS URI matching the assigned UUID is accepted. No client creation during lookup.
The stand uses a randomized path; use operator configuration, never query settings via admin.
A loopback TLS relay verified the compiled adapter against the unpublished sub-server.

`storeVlessSubscription` accepts authenticated v2 ciphertext in the caller's transaction,
locking owner then assignment and checking version, confirmed states, backend and resource.
No panel I/O under locks. The local refresh worker rechecks policy, lease and backend configuration.
See [encryption contract](../environment.md). PostgreSQL tests covered storage and reveal
separately from live retrieval. Metadata is not a decryption check: a stale revision can
appear available but returns 503 on reveal until re-sealed. No production dispatch yet.

### B2.14 — deletion, not disable, is the revocation primitive (measured 3.12.0)

New disposable stand `infra/xui-local/smoke-delete.py` (admin-scope token, same
echo-harness, `--network none`, tmpfs). Run:
`docker run --rm -i --network none --tmpfs /etc/x-ui -e XUI_INIT_WEB_BASE_PATH=/ --entrypoint python3 ghcr.io/mhsanaei/3x-ui:v3.12.0 - < infra/xui-local/smoke-delete.py`

Measured on 3.12.0 (`panelVersion` checked):

- **Add** (`clients/add`) does **not** restart Xray: 0 `xray_lifecycle` restarts within 33 s.
- **Delete** (`clients/bulkDel {emails:[…], keepTraffic:false}`) removes the client from
  every attached inbound and terminates the removed user's active stream in ~1 s — unlike
  `enable:false`, which left the stream up until the delayed restart. Reconnect is denied
  immediately and the old subscription stops returning the UUID.
- The delete still schedules the panel's `pending_restart` (`reason=clients_removed`,
  PID change) ~25 s later; that restart briefly drops unrelated streams, but they
  reconnect automatically with unchanged credentials. This is a brief, self-healing
  disruption on removal, not targeted kill of others.
- Replacement client with a fresh UUID connects immediately.

**Scope finding (adapter constraint):** the restricted `node-sync` token **cannot**
delete clients on 3.12.0 — `clients/del/:email` returns 404 (route absent from the image
despite being in the v3.12.0 source) and `clients/bulkDel` returns 403 (not in the
node-sync allowlist). Deletion requires an **admin** token. Before shipping
device-removal the worker needs either an admin-scope token (wider blast radius) or a
scoped panel extension allowing node-sync to `clients/bulkDel`.

### B2.5 — client state, not revocation proof

`setVlessState(target, key, externalId, action, signal?)` accepts explicit `suspend` or
`resume`. Verify pinned panel, assignment reference, UUID, subscription ID and unique local
inbound. Send only `enable` to `clients/update/:email?inboundIds=:id` when necessary.
Re-read after ACK or transport loss. A cancellation cannot roll back a dispatched write.
`panelEnabled` is NOT a worker observation. Do not auto-resume from cached group membership.

The built adapter used node-sync on the loopback stand. Repeated suspend/resume preserved
credentials. While disabled the old subscription still returned HTTP 200 with the same UUID.
An explicit resume reactivates the saved configuration. This is not credential rotation.

**Separate destructive acceptance test** in a fresh container only, from Git Bash at repo root:

```sh
docker run --rm -i --network none --tmpfs /etc/x-ui -e XUI_INIT_WEB_BASE_PATH=/ --entrypoint python3 ghcr.io/mhsanaei/3x-ui:v3.12.0 - < infra/xui-local/smoke-state.py
```

This test drives the same panel API directly. Two Xray VLESS/TCP clients use an isolated
loopback echo server; no real backend or internet. On 3.12.0 after a 32 s warmup, new
subject connections failed while control connected (32 denial probes over 33.12 s).
Existing streams initially continued. At 28.11 s both stopped echoing, coincident with
`pending_restart`, `clients_removed`, Xray PID 38 → 96. Control could reconnect. After
resume both connected with the original credentials. Timings are observations, not an SLA.
**Exit 1 is the failed isolation gate**, not a passing test. Do not mask it or use a global
restart as targeted revocation. No reliable active-session proof; automatic suspension
stays disabled pending a scoped, verified alternative. Superseded by the B2.15 decision
(global sweep accepted). Other transports and versions untested.

### B2.15 — isolated revocation is deny-or-restart, not both (measured 3.12.0)

Root-caused the delayed restart and measured the trade-off with long-lived (persistent)
client sessions, not reconnect probes. New disposable probe
`infra/xui-local/smoke-revoke.py` (echo harness, `--network none`, tmpfs, admin token):

```sh
docker run --rm -i --network none --tmpfs /etc/x-ui -e XUI_INIT_WEB_BASE_PATH=/ --entrypoint python3 ghcr.io/mhsanaei/3x-ui:v3.12.0 - < infra/xui-local/smoke-revoke.py false
docker run --rm -i --network none --tmpfs /etc/x-ui -e XUI_INIT_WEB_BASE_PATH=/ --entrypoint python3 ghcr.io/mhsanaei/3x-ui:v3.12.0 - < infra/xui-local/smoke-revoke.py true
```

`clients/bulkDel` always hot-removes the user via the Xray `RemoveUser` gRPC call
(no restart), which denies **new** connections immediately (measured 0.0 s). The panel
setting `restartXrayOnClientDisable` (default `"true"`) then decides whether a full core
restart is scheduled to sweep the removed client's still-open sessions:

- **`false` (hot apply only):** `restarts_after_delete=0`, control persistent session
  never dropped → **ISOLATION PASS**. But the removed client's already-open session
  **persisted** (`subject persistent-session loss = None`). Deny-only semantics.
- **`true` (default):** one delayed `pending_restart` (`reason=clients_removed`) at
  ~28.37 s drops **both** the subject and the control persistent sessions at the same
  instant (`restarts_after_delete=1`) → **ISOLATION FAIL**; the target session is
  terminated only because everyone is restarted.

The fork's own source states it: `internal/web/service/xray_depletion_restart.go` —
"the API removed a client's credential, and only a new process ends the sessions that
client still has open." `RemoveUser` never terminates an established VLESS/VMess/SS/Trojan
flow; `removalLeavesXraySessions` returns `true` for exactly those protocols.

**Conclusion:** 3X-UI 3.12.0 has no built-in primitive for *isolated termination* of an
active session. The choice is (a) isolated denial — new connections and the subscription
die immediately, others unaffected, but a currently-open tunnel survives until the client
reconnects — via `restartXrayOnClientDisable=false`; or (b) forceful termination via a
global restart that briefly drops every client. A fork/patch is out of scope per the
vendor-modification policy.

**Decision (2026-12-23): global sweep.** Revocation kills the removed client's active
session via the panel's default `restartXrayOnClientDisable=true` (one delayed full Xray
restart, measured ~28 s); the brief disruption of other clients is accepted because they
auto-reconnect with unchanged credentials. The probe reports the live mode as information,
and `restartXrayOnClientDisable=false` remains an optional deny-only alternative.