# Coolify: one public origin

Use `docker-compose.coolify.yml` from the repository root or paste it into a Compose resource.
SQL is embedded in the images. No repository preservation or host SQL mounts are needed.
Use a dedicated PostgreSQL volume. Never attach a shared cluster. Back up the DB and keys before upgrades.

1. Set `IMAGE_TAG=1.0.2` or a newer matching release of all three GHCR images
   (`the-one-vpn-portal`, `the-one-vpn-portal-web`, `the-one-vpn-portal-db-init`).
   Grant Coolify pull access to any private packages. When upgrading, keep the same
   resource, `pgdata` and credentials. Remove obsolete custom mounts at `/init.sql`,
   `/grants.sql` and `/managed.sql` if manually configured. Do not delete the database.
2. Assign the HTTPS domain to **web, internal port 8080**. Remove the old API
   domain. Do not publish database/API ports. Leave `PUBLIC_URL` unset or empty for
   Coolify to supply `SERVICE_URL_WEB_8080` to API, CORS and worker. Remove any
   old `Set PUBLIC_URL` placeholder. For a manual override or plain Docker Compose,
   set `PUBLIC_URL=https://vpn.example.com` (origin only, no trailing slash). nginx proxies `/api`, `/auth` and `/healthz`;
   browser requests are same-origin. No VITE secrets or build-time domain required.
3. Set `POSTGRES_PASSWORD`, `MIGRATOR_PASSWORD`, `RUNTIME_PASSWORD` independently
   (`openssl rand -hex 24` each). Keep existing bootstrap credentials on upgrades.
   Set persistent `SUBSCRIPTION_KEY_HEX` (`openssl rand -hex 32`); reuse the original
   key if subscriptions exist. Replacing it breaks decryption.
4. Configure `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, optional `OIDC_CLIENT_SECRET`,
   `VPN_ALLOWED_GROUPS` and `GROUP_ROLE_MAP`. Register the exact redirect URI
   `https://vpn.example.com/auth/callback`. Login returns to `/#/me`.
   Empty allowed groups deny access. Extra IdP secret references must be mapped
   explicitly into API and worker, directory secrets into API only.
5. Deploy. `db-init` and `migrate` must exit 0. Check `/healthz`, `/api/providers`,
   `/` and login. A healthy API does not prove a worker is processing jobs.

## Optional managed 3X-UI

Leave `XUI_PROFILES=[]` and the Compose `xui` profile off for identity-only use.
To enable, set `COMPOSE_PROFILES=xui` in the Compose environment (not just inside
containers). Verify Coolify starts `worker`; if your version filters profiles,
remove `profiles: [xui]` in the deployment copy to run it unconditionally.
Set `XUI_PROFILES` as a single JSON string with the real panel GUID and URLs:

```json
[{"id":"primary","guid":"11111111-1111-4111-8111-111111111111","base":"https://panel.example.com","subBase":"https://sub.example.com/links/"}]
```

Set `XUI_PRIMARY_TOKEN` (dedicated API token; 3X-UI 3.12.0 bulkDel needs admin
scope) and an independent persistent `XUI_PRIMARY_KEY` (`openssl rand -hex 32`).
For each extra profile explicitly map its token and key into both API and worker.
With profiles configured, migration also applies `scripts/postgres-xui-grants.sql`:
the shared runtime role can write panel/device records and delete devices. These
privileges are not row-scoped. Disabling requires stopping the worker, clearing
profiles and rerunning migration to restore baseline grants. This does not revoke VPN clients.

**Staging first:** validate real login, issue and removal before live rollout.
Panel deletion can trigger a delayed global Xray restart (ADR-0008). The local
`python3 scripts/smoke-coolify.py` uses disposable images and DB, tests routing,
worker startup and runtime permissions, not a live tunnel or external IdP.
