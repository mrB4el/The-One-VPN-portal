# Environment variables

`XUI_TOKEN` — Bearer token for the standalone [3X-UI probe](development/PROGRESS.md#8-3x-ui-adapter-research) and the opt-in local worker. Never pass it in argv. Not needed by the API.

### Local 3X-UI worker (lab only)

From `apps/server` after build: `node dist/cli/xui-worker.js --local-once`.
Use an isolated migrated lab database and the API's matching OIDC/policy settings and `SUBSCRIPTION_KEY_HEX`.
Pass secrets via the process environment, not the command line or browser. Additional worker settings:

- `XUI_BACKEND_ID`: enabled database row, kind `3xui`, exact base `http://127.0.0.1:2053`, credentialsRef `env:XUI_TOKEN`.
- `XUI_PANEL_GUID`, `XUI_INBOUND_ID`: trusted panel UUID and positive VLESS inbound ID.
- `XUI_TOKEN`: admin-scope token (deletion via `clients/bulkDel` is not in the node-sync allowlist on 3.12.0). `XUI_DERIVATION_KEY_HEX`: original 64 lowercase hex characters used for this assignment, independent of the encryption key.
- `XUI_SUB_BASE`: trusted HTTPS subscription base including links path and trailing slash; no query or credentials. The local compose does not publish a TLS subscription endpoint. Provide a trusted relay; never disable certificate verification.

`--local-once` has no scheduler. See [queue semantics](outbox.md#3x-ui-local) before running.

### Managed 3X-UI profiles (Strict)

Operator walkthrough: [Connecting a 3X-UI panel](connecting-xui.md) ·
[Подключение панели 3X-UI](connecting-xui.ru.md).

**Explicit assignment (C2.2).** As ADMIN, open Users → Details → Assign panel. Review the employee, panel and group before confirming. `GET /api/admin/xui/assignments/:userId` returns only eligible unassigned panels (`backendId`, `name`, `group`, `revision`). `POST` to the same path accepts only `{ backendId, revision }` with session, CSRF and strict rate limit. Both routes require ADMIN. The server uses the stored primary identity and group snapshot, not a live IdP lookup. It rechecks eligibility and the pinned panel under locks. A stale revision, ineligible user or existing assignment (including disabled) returns `409` without creating another job. Refresh the user and check Audit after an uncertain response.

Success means one local assignment, one `provision` intent and one `xui.assignment.requested` audit entry. Strict still refuses issue (`UNSUPPORTED`); this is not VPN access. Login-based planning is unchanged. No new environment variables or migrations.

Optional; with no environment profiles, use `XUI_PORTAL_PROFILES=true` to enable encrypted admin registration and worker discovery. Leave it off for identity-only deployments. Set the same profiles, secrets, database, primary IdP and group policy in the API and worker. Example shape only (replace the example GUID, URLs and subscription path with deployment values):

```json
[{"id":"office","base":"https://panel.example.org","guid":"932c80ee-4b24-4a14-951f-24449775c137","subBase":"https://sub.example.org/links/"}]
```

- `XUI_PROFILES` is that JSON array. Each ID, panel GUID and base URL must be unique. For the `office` profile, inject `XUI_OFFICE_TOKEN` (admin scope) and `XUI_OFFICE_KEY` (independent 64 lowercase hex derivation key), plus `SUBSCRIPTION_KEY_HEX`. Never put keys in JSON, Git or browser storage. The only plain HTTP panel base accepted is the loopback stand `http://127.0.0.1:2053`. The subscription base must be HTTPS.
- Restart both processes after changing server-side configuration. From `apps/server` after build, launch `node dist/cli/xui-worker.js --watch-managed` separately. It checks enabled managed panels in ID order, one job per panel per pass, waiting two seconds between passes. SIGINT/SIGTERM drains the current operation. No automatic start in the API. Legacy `env:XUI_TOKEN` rows are not migrated.
- In **VPN panels** as ADMIN, choose the configured profile, check the connection, choose a local enabled VLESS inbound, primary provider/group, name and limit (1–20). Save enables synchronization, not new VPN issuance. A deployed assignment pins the profile, endpoint, GUID, inbound and group. Disable works offline; it pauses sync, **not** active tunnels. Changing a secret or deleting a profile is not revocation.
- [Strict behavior and device reservations](outbox.md#managed-3x-ui). No new migration. Device removal deletes the panel client; with the panel default `restartXrayOnClientDisable=true` this **ends the removed device's active session** via one delayed Xray restart, and other clients briefly reconnect (accepted). `restartXrayOnClientDisable=false` is an optional deny-only alternative (open session persists). The **VPN panels → Check connection** probe reports the live mode (global sweep / deny-only / unreadable).

[Optional linkOnly flag in OIDC_EXTRA_PROVIDERS](identity-linking.md).
[Login labels and pause controls](multi-oidc.md) use the database; issuer, credentials and role mappings remain server-side.

[Directory monitoring](directory-polling.md): `DIRECTORY_PROVIDERS`, `DIRECTORY_SECRET_*`, `DIRECTORY_POLL_SECONDS`, `DIRECTORY_RETRY_SECONDS`, `DIRECTORY_TTL_SECONDS` (loaded by `providers/directory/registry.ts`).

All configuration is read from environment variables at startup
(`apps/server/src/config.ts`). Invalid or missing values fail fast with a
readable error. Copy `.env.example` → `.env` and fill in.

| Variable | Default | Notes |
|---|---|---|
| `NODE_ENV` | `development` | `production` enables secure cookies by default |
| `PORT` | `8080` | Listen port inside the container |
| `HOST` | `0.0.0.0` | Bind address |
| `LOG_LEVEL` | `info` | pino level; secrets are redacted regardless |
| `DATABASE_URL` | — | **Required.** PostgreSQL 16 connection string |
| `PUBLIC_URL` | `http://localhost:8080` | Base URL of this portal; used for the OIDC `redirect_uri` (`<PUBLIC_URL>/auth/callback`) |
| `OIDC_EXTRA_PROVIDERS` | `[]` | JSON array of secondary issuers with independent policies; see [configuration](multi-oidc.md). |
| `OIDC_SECRET_*` | unset | Required only when referenced by an extra provider. Inject into API only. |
| `OIDC_ISSUER_URL` | — | **Required.** Authentik / Entra ID issuer URL |
| `OIDC_CLIENT_ID` | — | **Required.** |
| `OIDC_CLIENT_SECRET` | empty | Empty ⇒ public client with PKCE (no secret exchanged) |
| `OIDC_SCOPES` | `openid profile email` | Space-separated |
| `OIDC_GROUPS_CLAIM` | `groups` | ID-token claim carrying group membership |
| `POST_LOGIN_REDIRECT` | `/me` | Where the browser goes after successful login |
| `VPN_ALLOWED_GROUPS` | empty | Comma-separated IdP groups granting VPN access. **Empty ⇒ nobody is admitted (fail closed)** |
| `GROUP_ROLE_MAP` | empty | `group:role,...` maps IdP groups to portal roles (`user`/`operator`/`admin`); highest wins |
| `SESSION_TTL_SECONDS` | `86400` | Maximum web session lifetime in seconds. ADMIN → Security can shorten it for new sessions. |
| `COOKIE_NAME` | `portal_session` | Auth cookie name |
| `COOKIE_SECURE` | auto | `true` when `NODE_ENV=production`, override explicitly if needed |
| `CORS_ORIGIN` | `http://localhost:5173` | Frontend origin(s), comma-separated. Strict: API only trusts this origin |
| `RATE_LIMIT_GLOBAL_MAX` | `100` | Requests/minute per IP, global |
| `RATE_LIMIT_STRICT_MAX` | `20` | Stricter limit applied to `/auth/*` |
| `BODY_LIMIT_BYTES` | `262144` | 256 KiB request body cap |

## Web session limit (C3.3)

Before deploying, back up PostgreSQL and apply `20261220125447_session_policy` with the updated runtime grants. Session issuance requires the seeded `SessionPolicy` row. No new environment variables.

Under **Security**, an ADMIN can set a whole-second limit from 900 through `SESSION_TTL_SECONDS` (up to 2147483647), or restore the server setting. A lower server maximum always wins. Below 900 only reset is available. The limit applies at issuance, not on activity. For linked sign-ins the same limit also bounds the age of the primary confirmation. Existing sessions and VPN connections are unchanged.

`GET /api/admin/security` returns the configured and effective limits with a revision. `POST` requires CSRF and `{revision, limitSeconds}` (`null` resets). On 409 reload and review the current policy. Both operations require ADMIN. Audit: `security.update`.

## Docker Compose (API and PostgreSQL only)

- Use a private, untracked `.env` at repository root for Compose interpolation. `POSTGRES_USER` and `POSTGRES_DB` default to `portal`; use simple alphanumeric identifiers. Set `POSTGRES_PASSWORD` to a random URL-safe value, e.g. the output of `openssl rand -hex 24`. Empty values fail validation. Changing the password in `.env` alone does not rotate credentials in an existing volume.
- Set distinct `MIGRATOR_PASSWORD` and `RUNTIME_PASSWORD` (alphanumeric, e.g. separate `openssl rand -hex 24` outputs). Compose builds a separate `DATABASE_URL` for each service. See [PostgreSQL roles](postgres-roles.md) and [policy migration and proxy logging](security-hardening.md) **before upgrading**. Never share expanded `docker compose config` output; use `config --quiet`. PostgreSQL has no published host port. Use a separate database for standalone WSL development.
- API runs as `node`, with `NODE_ENV=production`, `HOST=0.0.0.0`, internal port 8080, HTTP IdP discovery not enabled. Host binding is `127.0.0.1:${PORT:-8080}`. Keep secure cookies and terminate HTTPS at a reverse proxy. Set external `PUBLIC_URL`, real OIDC issuer/client and the allowed groups. The example uses placeholder URLs; it does not configure a working IdP.
- Back up existing data first. Startup applies pending migrations automatically; failure prevents the API starting. `docker compose down` preserves the named volume. Do not use `down -v` on persistent installations. The app health check includes a database query, not IdP or VPN availability.
- `bash scripts/smoke-compose.sh` in Git Bash uses Docker Desktop, OpenSSL and curl, a random localhost port and disposable project. It checks startup, authentication boundary, image contents, migrations and restart, then removes only its own resources. No external login is attempted.

## Group snapshots and administrative unblock

`OIDC_GROUPS_CLAIM` must supply a complete list of non-blank strings or a single group string. An explicit empty list removes all memberships from this issuer for this user. Missing or malformed values, `hasgroups: true` or a distributed claim marker for the group field deny login and revoke local sessions without replacing the last full snapshot. Graph expansion is not implemented. Ensure IdP mappings emit complete groups; a silently truncated list has no detectable marker.

`POST /api/admin/users/:id/unblock` removes a local block only. A blocked user transitions to `DISABLED` (`REAUTH_REQUIRED`), with no automatic `resume`. Ask the user to sign in again via OIDC. A successful policy check may restore portal access; this is not confirmation of VPN provisioning. Repeating unblock on an already unblocked user does not change their status.

## Disposable test database (SEC-001)

- `pnpm --filter server test:unit` does not load database setup.
- Windows Git Bash: `bash scripts/test-wsl.sh` (Docker Desktop, OpenSSL, WSL with nvm/Node 22 and pnpm). Creates ephemeral PostgreSQL 16 capped at 384 MiB with a random local port and password, runs tests serially by file and stops the container on exit. Optional Vitest file filters follow the script name. After host interruption check `docker ps -a --filter label=portal.test=disposable` for leftovers.
- Manual `pnpm test` requires **TEST_DATABASE_URL** exported in the shell. Only `postgresql://portal_test:***@127.0.0.1:<port>/portal_test` (1024–65535, no query) is accepted. Reserve this role and DB exclusively for tests. Never use a tunnel or shared database. Setup runs migrations and **truncates tables**. `DATABASE_URL` is never a fallback; an explicitly supplied application URL naming `portal_test` is rejected. URL checks cannot prove a server is disposable, so prefer the script.

## Rules

- Secrets (`OIDC_CLIENT_SECRET`, DB password, future backend service tokens)
  live **only** in the environment / external secret store — never in Git.
- Backend service tokens (Phase 2/3) are stored as `credentials_ref` in the
  `backends` table pointing at an external secret store; plaintext never
  touches the database or logs.
- Subscription URLs are bearer secrets (§18): masked in logs and audit, shown
  only to the owner and operators.

## Web SPA · iteration A

- `pnpm --filter web dev` runs Vite. Dev defaults: `VITE_API_BASE=http://localhost:8080` (web build input, `apps/web/.env.local`), `PUBLIC_URL=http://localhost:8080`, `POST_LOGIN_REDIRECT=http://localhost:5173/#/me`, `CORS_ORIGIN=http://localhost:5173` (API process). Use the same hostname for cookies. Never expose a secret through Vite. Production defaults to same-origin requests. Serve the SPA for `/me`, proxy `/api/*` and `/auth/*` unchanged, disallow proxy caching and callback query logging. Do not send sensitive URLs to analytics.
- `SUBSCRIPTION_KEY_HEX`: **optional server secret**, exactly 64 hex characters, separate 32 random bytes, delivered through a secret manager to the API process. No default. Unset means metadata only. Never reuse a panel, database or OIDC credential. Preserve key backups separately; before rotation re-encrypt or reissue the affected subscriptions. No automatic legacy conversion. No new migrations.
- `GET /api/me/subscriptions` returns only own device IDs, labels, protocols, availability and last confirmed sync. No secret in GET. `POST /api/me/subscriptions/:id/reveal` requires a session and CSRF, no body. Returns `{url}` to the owner only for an active, authorised account and a confirmed enabled CSQTT or 3xui VLESS device and assignment, not for unconfirmed or suspended access. `404` unavailable, `503` unreadable. UI draws QR locally; hides after 60s or when the tab becomes hidden. Explicitly copied data remains in the OS clipboard.
- CSQTT reader contract: `VpnDevice.subscriptionCiphertext = v1.<iv>.<ciphertext>.<tag>` (unpadded base64url, AES-256-GCM, unique random 12-byte IV per encryption, 16-byte tag); UTF-8 AAD `vpn:v1:<userId>:<backendId>:<deviceId>` using decimal IDs. Payload: private HTTPS subscription URL ≤2048 bytes. Never pass an opaque legacy reference as plaintext. Revocation at the panel remains mandatory.
- 3X-UI VLESS uses the same encryption parameters but `v2` and AAD `vpn:v2:3xui:vless:<userId>:<backendId>:<deviceId>:<assignmentId>:<version>:<externalResourceId>`. Device and assignment references must match. A version change requires a new seal. Never reuse the derivation key for encryption. Only internal code accepts a trusted HTTPS subscription base including the actual path and trailing slash; never source this from a user or assume `/sub/`. No automatic worker dispatch, additional environment variables or migrations in B2.4.