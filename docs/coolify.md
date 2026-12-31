# Coolify: one public origin

Use `docker-compose.coolify.yml` from the repository root or paste it into a Compose resource.
SQL is embedded in the images. No repository preservation or host SQL mounts are needed.
Use a dedicated PostgreSQL volume. Never attach a shared cluster. Back up the DB and keys before upgrades.

**Before upgrading to 1.12.0:** review failed device removals and rotations. An enabled panel with a matching GUID can resume an exhausted `REVOKE_PENDING` intent on the first worker poll. Depending on panel settings this may restart Xray and briefly disconnect other clients. New network failures wait five minutes between recovery checks per job. A successful probe is not revocation proof. Native panel absence blocks replacement until key revocation can be verified.

1. Set `IMAGE_TAG=1.20.1` or a newer matching release of all three GHCR images
   (`the-one-vpn-portal`, `the-one-vpn-portal-web`, `the-one-vpn-portal-db-init`).
   Grant Coolify pull access to any private packages. When upgrading, keep the same
   resource, `pgdata` and credentials. Remove obsolete custom mounts at `/init.sql`,
   `/grants.sql` and `/managed.sql` if manually configured. Do not delete the database.
2. Assign the HTTPS domain to **web, internal port 8080**. Remove the old API
   domain. Do not publish database/API ports. Set `PUBLIC_URL=https://vpn.example.com` to the actual
   browser origin, without a trailing slash or internal port. This sets API, CORS and worker together.
   Leave it blank only if `SERVICE_URL_WEB_8080` matches that origin exactly. A bare
   `SERVICE_FQDN_WEB_8080` lacks the scheme. `Invalid login origin` happens before password verification;
   correct the URL and redeploy rather than resetting the password. nginx proxies `/api`, `/auth` and `/healthz`;
   browser requests are same-origin. No VITE secrets or build-time domain required.
3. Set `POSTGRES_PASSWORD`, `MIGRATOR_PASSWORD`, `RUNTIME_PASSWORD` independently
   (`openssl rand -hex 24` each). Keep existing bootstrap credentials on upgrades.
   Set a persistent `SUBSCRIPTION_KEY_HEX` (`openssl rand -hex 32`) for VPN issuance
   or confidential OIDC. Reuse the original key on upgrade. Never replace a live key.
   Remove old `Set ...` placeholders; leave unused optional settings empty.
4. Set `BOOTSTRAP_ADMIN_PASSWORD` in Coolify (generate privately with `openssl rand -hex 24`).
   The API always creates local `admin`, independent of OIDC. Without a valid initial
   password (16–256 characters) local login stays locked. After first login remove the
   variable and redeploy. Changing the variable does not reset the stored scrypt hash.
   Keep the password in your vault. Local sessions last at most one hour.
   Leave `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` empty to configure
   the primary provider from **Administrator login → Identity providers**. Use an HTTPS
   issuer and register the displayed callback (`https://vpn.example.com/auth/callback`).
   Set scopes, group claim, allowed groups and role mapping. Only local admin can save.
   Restart API and worker together after saving. Changing issuer or client ID clears
   the previous secret unless replaced. Back up the DB and encryption key separately.
   Alternatively set issuer and client ID together in the environment, optional secret,
   `VPN_ALLOWED_GROUPS` and `GROUP_ROLE_MAP`. These take precedence and lock the editor.
   Do not remove existing environment settings before preparing the replacement:
   absent providers revoke access for their users on policy refresh.
   Empty allowed groups deny access. Extra IdP secret references must be mapped
   explicitly into API and worker, directory secrets into API only.
5. Deploy. `db-init` and `migrate` must exit 0. Check `/healthz`, `/api/providers`,
   `/` and login. A healthy API does not prove a worker is processing jobs.

## Optional managed 3X-UI

Leave `XUI_PROFILES=[]` and the Compose `xui` profile off for identity-only use.

With a registered profile, **VPN panels → Check connection** works before OIDC groups exist.
It checks the panel GUID, supported version and read access to inbounds, not write access,
worker health or selective revocation. Only enabled local VLESS inbounds with a positive
port are eligible. A missing saved inbound requires explicit replacement. **Rename**
changes only the display name and editor revision, even if the panel is disabled or offline.
For **Add 3X-UI profile**, keep a configured environment profile or set `XUI_PORTAL_PROFILES=true` in the updated Compose file with `COMPOSE_PROFILES=xui` and a stable `SUBSCRIPTION_KEY_HEX`. The flag must reach migrate, API and worker. See [onboarding](connecting-xui.md). Leave both registration and profiles off for identity-only deployments.

**Optional portal-managed token (1.2.0).** After applying migration
`20261222140000_xui_token` and the managed XUI grants, set `managedToken: true`
in the approved HTTPS profile object in `XUI_PROFILES` (JSON: `"managedToken":true`).
Leave its `XUI_<ID>_TOKEN` empty on both API and worker. Keep the existing independent
`XUI_<ID>_KEY` and `SUBSCRIPTION_KEY_HEX` backed up and identical across processes.
This initial configuration needs a redeploy. A pending profile cannot serve requests.
In **VPN panels**, choose **Connect profile** or **Rotate token** and **Verify and save**.
The portal checks status, GUID and inventory before replacing the encrypted token.
It does not check write permissions, mint tokens or revoke old ones in 3X-UI.
If activation is unconfirmed after saving, refresh the catalog and check the connection
before retrying or revoking anything. The API reloads on save; replicas refresh on catalog read, probe, enable or their
minute timer, and the managed worker refreshes before each cycle. Allow active jobs
to finish and verify the replacement before revoking the old token upstream.
Stored tokens are bound to both keys, ID, GUID and URLs. Changing those values in
place prevents decryption. The affected profile is marked unavailable and cannot be
overwritten in the editor. Other valid profiles remain usable. Restore matching
configuration and database together; database-only repairs apply on refresh. Removing a target does not erase its encrypted row.
To enable, set `COMPOSE_PROFILES=xui` in the Compose environment (not just inside
containers). Verify Coolify starts `worker`; if your version filters profiles,
remove `profiles: [xui]` in the deployment copy to run it unconditionally.
Set `XUI_PROFILES` as a single JSON string with the real panel GUID and URLs:

```json
[{"id":"primary","guid":"11111111-1111-4111-8111-111111111111","base":"https://panel.example.com","subBase":"https://sub.example.com/links/"}]
```

Set `XUI_PRIMARY_TOKEN` (dedicated API token; 3X-UI 3.12.0 bulkDel needs admin
scope) and an independent persistent `XUI_PRIMARY_KEY` (`openssl rand -hex 32`).
For each extra **environment** profile explicitly map its token and key into both API and worker.
With profiles configured, migration also applies `scripts/postgres-xui-grants.sql`:
the shared runtime role can write panel/device records and delete devices. These
privileges are not row-scoped. Disabling requires stopping the worker, clearing
profiles and rerunning migration to restore baseline grants. This does not revoke VPN clients.

**Staging first:** validate real login, issue and removal before live rollout.
Panel deletion can trigger a delayed global Xray restart (ADR-0008). The local
`python3 scripts/smoke-coolify.py` uses disposable images and DB, tests routing,
worker startup and runtime permissions, not a live tunnel or external IdP.

### Logical restore rehearsal

Run `python3 scripts/smoke-restore.py` with local Docker. It applies the migration
SQL to isolated PostgreSQL 16, seeds synthetic records, rejects a truncated dump
without leaving tables, then restores the complete dump to a fresh database.
It checks user, backend, job state, sequence and idempotency. No external DB,
S3 archive, runtime grants or encryption keys are used. This is not a test of
the production volume backup; restore that separately in isolated staging.