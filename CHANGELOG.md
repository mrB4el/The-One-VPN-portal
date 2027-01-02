# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.21.0] - 2027-01-02

- LucX compatibility: accept numbered LucX builds without a portal update. Untested releases must pass read-only inventory and client API checks during discovery. Existing identity, ownership and protocol checks still apply.
- Show the detected and last tested LucX versions in the connection editor. Warn about untested builds. Stock 3X-UI support is unchanged.
- Retry release manifest inspection up to five times before failing publication.

## [1.20.1] - 2026-12-31

- Bulk retry no longer aborts with a generic error when one job fails: the rest are processed, and skipped and failed job IDs are shown.

## [1.20.0] - 2026-12-31

- Global queue console: open pending, running, delayed or failed/unsupported jobs across all panels. Inspect a panel's failures directly from Overview.
- Filter by user and backend, browse beyond the first 50 jobs, and discard retry confirmations when changing the selection. No database migration.

## [1.19.1] - 2026-12-31

- Hide stale removal retries and recovery times after assignment or device changes. Skip automatic panel probes for obsolete targets.
- Gate publication on a disposable PostgreSQL restore drill. Cover competing administrators, worker recovery and a repeated panel refusal.

## [1.19.0] - 2026-12-31

- Jobs distinguishes a panel recovery check from a queued retry and explains why unsupported provisioning cannot be replayed.
- Single retries from the admin UI now reject stale attempts, like bulk retries. Unsupported device removals wait five minutes between automatic checks.

## [1.18.2] - 2026-12-31

- A device removal refused as unsupported by an upgraded panel is retried once the panel is supported, instead of staying stuck.

## [1.18.1] - 2026-12-31

- Support LucX 3.13.5-lucx.435; device issuing was refused after upgrading the panel.
- Other LucX protocols on the same panel no longer break reading its connection list.

## [1.18.0] - 2026-12-31

- The page footer links to the project repository on GitHub.
- Administrators see, per panel, how many removed device keys have no revocation evidence.

## [1.17.0] - 2026-12-31

- After a panel is added, its connection form opens with a read-only check already running.
- Used VPN connections can be archived: history is kept, and keys without revocation evidence require explicit acceptance. Includes a database migration.
- Administrators can compare one issued device with its VPN panel on demand. The check is read-only and does not prove revocation.

## [1.16.0] - 2026-12-31

- Recheck access after confirmed primary Authentik group loss when complete direct membership is available. Repair missing local suspension jobs without replaying failed writes.
- Allow explicit administrator reassignment after verified suspension without restoring old device credentials. Support manual retry of panel authentication failures after credential repair.
- Revalidate the worker lease before client creation and preserve cleanup handles after interrupted issuance.
- Report safe startup failure reasons, display operator identities and retain panel IDs in new audit events. No new database migration.

## [1.15.0] - 2026-12-29

- Permanently remove disabled 3X-UI/LucX connections with no assignments, devices or jobs. Apply the new database migration and refreshed grants. The upstream server and its portal profile are unchanged.

- Allow admins to remove unused portal-managed profiles even when unreadable. Clear local credentials only; never revoke upstream keys or remove assigned profiles. Reject root-only subscription URLs before persistence.

## [1.14.1] - 2026-12-28

- Fix disabling a 3X-UI panel that has multiple access groups. Array-valued `accessGroups` is compared by normalized group contents instead of object identity. No schema change.
- Allow registering CSQTT-only LucX profiles without a subscription base URL. The API accepts an omitted `subBase` only for verified LucX profiles with a local CSQTT inbound; VLESS, AWG, static profiles and legacy configuration remain strict. The profile form no longer marks the field required.


## [1.14.0] - 2026-12-28

- Support LucX-UI `3.12.0-lucx.431` and `3.12.0-lucx.434`.
- Optional CSQTT Native removal verification through the CSQTT panel API (`memberCheckBase` / `memberCheckKey`). Deletion is confirmed only when both the LucX client and CSQTT member are absent. Otherwise the existing unverified-slot rule applies.
- Update panel editor help and warnings for Native CSQTT verification.


## [1.13.0] - 2026-12-28

- Redesign 3X-UI administration: separate user connections from server profiles, on-demand connection form and labelled device limits.
- CSQTT Native explicit removal releases the owner's device slot after panel-confirmed absence. Keep failed revocation and identity for administrators; no automatic replacement.
- Recheck older failed Native removals read-only, avoid blind deletion and retain audit.


## [1.12.0] - 2026-12-28

- ADMIN: retry eligible failed resync and device revocation jobs individually or from the filtered list. Confirm the affected panels first. Stale selections are skipped; retries are audited.
- **Upgrade behavior:** managed workers can resume exhausted device revocations, including legacy `REVOKE_PENDING`, after verifying the panel GUID. Removal may restart Xray and briefly disconnect other clients. No migration.
- A missing Native client is not proof of key revocation. Keep the device blocked and report the distinction to the owner and administrator.

## [1.11.1] - 2026-12-25

- Fix QR and text reveal for existing CSQTT devices. Accept bounded `csqtt://` payloads only for CSQTT, without navigating to them. HTTPS and file delivery are unchanged. No migration or key rotation.

## [1.11.0] - 2026-12-25

Upgrade all three images together (`IMAGE_TAG=1.11.0`); no database migration.

- LucX .431: optional CSQTT Native using the existing panel admin token. No Member API proxy required. Explicit consent before assignment; existing Strict assignments never downgrade.
- Wait for a stable client link distinct from the stable shared inbound link. Native cannot verify member activation or revocation; removal remains unconfirmed and does not trigger automatic replacement.

## [1.10.0] - 2026-12-25

Upgrade all three images together (`IMAGE_TAG=1.10.0`). No schema migration from 1.9.1.

### Added
- Creating an enabled managed panel now queues one initial device per eligible existing employee through the worker. Check selected groups before enabling. Existing panels are not backfilled.
- Optional automatic LucX CSQTT key lookup via a protected same-origin read-only proxy. Configure the proxy separately; manual settings remain supported.

## [1.9.1] - 2026-12-25

Upgrade all three images together (`IMAGE_TAG=1.9.1`). No schema migration from 1.9.0.

### Changed
- Show LucX inbound labels and reasons for unavailable targets. Remote nodes remain read-only.
- Allow administrators to configure Member API and local VLESS subscription endpoints on existing portal profiles.
- Add local AmneziaWG 3.0 and VLESS support. Verify exports before assigning users.

### Fixed
- Update the protocol on inbound selection and omit the incorrect LucX token warning.

## [1.9.0] - 2026-12-25

Upgrade all three images together (`IMAGE_TAG=1.9.0`). Back up PostgreSQL before
applying the additive migration for the nullable User.adminBaseRole column.

### Added
- Administrators can grant and revoke manual administrator rights for eligible users.

### Fixed
- LucX discovery now accepts mixed inventories with cover, tproxy and gateway
  listeners without making those listeners assignment targets.

## [1.8.0] - 2026-12-25

Upgrade all three images together (`IMAGE_TAG=1.8.0`). No schema migration.
Existing single-group policies remain valid. Select **All** only for panels
intended for every eligible VPN user.

### Changed
- Clarified the employee connection workflow with explicit access/device/connect
  steps and clearer device issuance states.
- Clarified VPN panel setup with a three-step operator workflow.

### Added
- Audit rows now show resolved actor and target names, with email for
  non-local users and a role fallback for local administrators.
- VPN panel policies can grant the same panel to multiple IdP groups. The
  administrator selects groups explicitly, and every login, worker operation
  and secret reveal rechecks membership in at least one selected group.

## [1.7.0] - 2026-12-25

Upgrade all three images together (`IMAGE_TAG=1.7.0`). No schema migration.
Export the existing encryption key before enabling portal-managed profiles.

### Added
- LucX-UI 3.12.0-lucx.431 panels: CSQTT and AmneziaWG 3.1 device issuance, encrypted file/URL delivery, readback and confirmed deletion. Managed profiles discover LucX inbounds and require a CSQTT member API URL/key for CSQTT. The public subscription endpoint is never used for CSQTT. LucX runs with PolyForm Noncommercial terms; verify rights before production use.

## [1.6.0] - 2026-12-25

Upgrade all three images together (`IMAGE_TAG=1.6.0`). Keep the existing worker, profiles and encryption key. Back up the database and key separately before adding panels. Do not downgrade while portal-managed profiles need to issue or revoke access.

### Added
- Register multiple public HTTPS 3X-UI profiles from VPN panels, including automatic GUID discovery, encrypted configuration, token rotation and worker reload. Existing environment profiles remain supported. No schema migration. For a first profile without environment targets, use the updated Compose file and `XUI_PORTAL_PROFILES=true`.

## [1.5.1] - 2026-12-25

Upgrade all three images together (`IMAGE_TAG=1.5.1`). No migration or key changes.

### Fixed
- Eligible users can request their first 3X-UI device while provisioning. Activation commits with validated subscription storage, not merely with client creation.
- Owners can cancel a stale first request that stopped before panel dispatch and reserve again. No automatic replay of old requests.

### Changed
- CI checks managed token rotation against both supported panel releases and verifies the gateway version with and without the worker.

## [1.5.0] - 2026-12-25

Upgrade all three portal images together (`IMAGE_TAG=1.5.0`). No schema or
credential changes. No panel upgrade required. Keep MCP disabled unless another
integration needs it. Removal may restart Xray and interrupt unrelated clients.

### Added
- Support for exactly 3X-UI 3.13.0 alongside 3.12.0. Other releases remain blocked.
- Check connection reports the MCP setting on 3.13.0 via REST, without enabling MCP or invoking tools.
- Real TLS subscription, owner rotation and removal, two-device block and recovery checks on both panel versions.
- English and Russian onboarding guides under `docs/connecting-xui*.md`.
- `/healthz` now returns the deployed application `version` alongside `status` and `uptimeSeconds`, for easy machine parsing.

## [1.4.1] - 2026-12-24

Upgrade all three images together with `IMAGE_TAG=1.4.1`. No database migration
or configuration change is required from 1.4.0.

### Fixed
- Logout no longer requires `UPDATE` privileges on the `Session` table. The
  restricted runtime role can now delete the user's session and write the
  `auth.logout` audit event without returning HTTP 500.

## [1.4.0] - 2026-12-23

Upgrade all three images together with `IMAGE_TAG=1.4.0`. No new database migration from 1.3.0. Back up PostgreSQL and retain existing credentials and keys. Revocation of a device now uses global sweep: removing it ends its active session via the panel's Xray restart, briefly interrupting other clients (they auto-reconnect).

### Added
- The 3X-UI panel probe now reports the live revocation mode (`restartXrayOnClientDisable`): global sweep vs. deny-only. Revocation now uses **global sweep** — removing a device ends its active session via the panel's default Xray restart, accepting a brief disruption of other clients (auto-reconnect).

### Fixed
- Unknown panel job and assignment errors now show a localized safe failure label instead of a boolean value. Web panel registrations are validated statically, and device-enabled modules require a worker handler.

## [1.3.0] - 2026-12-23

Upgrade all three images together with `IMAGE_TAG=1.3.0`. No new database migration from 1.2.0. Back up PostgreSQL and retain existing credentials and keys. Selective termination of active tunnels on 3X-UI 3.12.0 remains unverified.

### Fixed
- Assignment and device suspension workers no longer consume each other’s jobs.

### Added
- Panel modules for transactional login planning and capability-based admin monitoring. The 3X-UI adapter reports inbound traffic, status and panel-estimated online clients.
- Admin overview with VPN assignments, panel configuration, recent jobs and audit events.

### Changed
- Panel assignment, worker dispatch, admin editors and subscription delivery now use registered modules. Existing 3X-UI assignment URLs and URL/QR subscriptions remain supported. Unknown panel types cannot reveal credentials.
- Device management uses `/api/me/devices` with a scoped legacy alias. Resync retry eligibility follows the registered panel module.
- Admin tables use grouped mobile rows; settings and 3X-UI panels have clearer status and focus indicators.

## [1.2.0] - 2026-12-23

Upgrade all three images together with `IMAGE_TAG=1.2.0`. Back up PostgreSQL and retain existing keys. The migration adds `XuiToken`; managed tokens are opt-in. Selective revocation of active tunnels on 3X-UI 3.12.0 remains unverified.

### Changed
- Refreshed sign-in, account and admin navigation with neutral surfaces, system typography and a segmented platform picker. Published accent colors still apply.

### Added
- Optional `managedToken: true` for approved 3X-UI profiles. Administrators can activate and rotate a verified API token without redeploying. Requires the `XuiToken` migration and managed grants.
- VPN panels: verify registered 3X-UI connections before OIDC setup, inspect version and eligible VLESS counts, and rename panels without contacting them or invalidating worker intents.

### Fixed
- A corrupt or rekeyed stored token affects only that profile; healthy profiles keep working and the admin sees an unavailable warning.
- Saving a token during a read outage reports `activationPending` instead of HTTP 500; probes and enable checks always use the latest stored token.
- Editing a panel no longer silently selects another inbound when the saved one disappears.

## [1.1.2] - 2026-12-22

### Added
- Security: change the local admin password using the current password. All local admin sessions end on success. Bootstrap credentials do not override the new password.
- Portal appearance: preview low-contrast accents, see per-color guidance and correct contrast in one click before publishing or exporting.
- The footer displays the web build version. Upgrade all three images together; no database migration required.

## [1.1.1] - 2026-12-22

### Fixed
- Local admin login distinguishes a rejected browser origin from a wrong password. Origin checks remain mandatory.
- Coolify: set `PUBLIC_URL` to the external HTTPS origin if the generated URL differs. Redeploy with `IMAGE_TAG=1.1.1`; keep the database and keys. No password reset is needed for an origin mismatch.

### Repository
- Historical Git identities were normalized to `mrB4el`. Earlier release tags now point to identical source trees with new commit IDs. Existing clones need resynchronization.

## [1.1.0] - 2026-12-21

### Added
- Local `admin` is provisioned at startup, even without OIDC. Initialize once via `BOOTSTRAP_ADMIN_PASSWORD`; local login remains locked until set.
- Configure the primary OIDC provider and group policy in the admin panel. Stored client secrets are encrypted using a key derived from `SUBSCRIPTION_KEY_HEX`. Environment configuration takes precedence.

### Deployment
- Update the Coolify Compose definition and set `IMAGE_TAG=1.1.0`. Preserve existing database credentials, volume and encryption key. Remove placeholder values. Restart API and worker after saving OIDC settings. See `docs/coolify.md`.

## [1.0.2] - 2026-12-21

### Fixed
- Coolify no longer mounts SQL from the host. The new `the-one-vpn-portal-db-init` image ships the bootstrap script; the server image ships both grant scripts. This fixes `psql: /init.sql: Is a directory`.
- CI exercises initialization, migrations and redeployment from a directory containing only the Compose file.

### Upgrade
- Use [the 1.0.2 Compose file](https://github.com/mrB4el/The-One-VPN-portal/blob/v1.0.2/docker-compose.coolify.yml) with `IMAGE_TAG=1.0.2`. Allow pulls of all three GHCR packages. Keep the existing database volume and credentials.

### Changed
- Coolify uses `SERVICE_URL_WEB_8080` for API, CORS and worker unless `PUBLIC_URL` is set.

## [1.0.1] - 2026-12-21

### Deployment
- Set `IMAGE_TAG=1.0.1` and route HTTPS to `web:8080`. Use the matching SQL files and [Coolify setup](https://github.com/mrB4el/The-One-VPN-portal/blob/v1.0.1/docs/coolify.md).
- Images: `ghcr.io/mrb4el/the-one-vpn-portal:1.0.1` and `ghcr.io/mrb4el/the-one-vpn-portal-web:1.0.1`.

### Known limitation
- 3X-UI 3.12.0 can restart Xray about 25 seconds after client deletion. Removing or rotating a key may briefly disconnect other users. Test on staging before rollout.

### Fixed
- Issuing a second managed VLESS device no longer conflicts with the first.
- Cancelling an unstarted request also cancels its job. A started request can no
  longer be discarded while the panel may be creating its client.

### Added
- Owner-confirmed removal and key rotation after panel readback. Blocking during issuance queues cleanup for the in-flight device.
- Same-origin web image, Coolify Compose stack, optional managed XUI worker,
  deployment smoke test and runtime grants for managed panels.
- Employee accounts refresh pending device subscriptions without auto-revealing secrets.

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