# Connecting a 3X-UI panel

> Русская версия: [Подключение панели 3X-UI](./connecting-xui.ru.md)

How to bring a 3X-UI panel under the portal's management: panel prerequisites,
portal configuration, the admin setup flow, access issuance and the background worker.

## 1. Panel prerequisites

- **3X-UI `v3.12.0`** — the portal is pinned to this version.
- **Admin-scope API token** (not `node-sync`): device removal/revocation deletes
  clients on the panel, which requires admin scope. Mint it on the panel:
  ```bash
  ./x-ui setting -getApiToken=true -tokenScope=admin -tokenName=portal
  # prints: apiToken: <token>
  ```
- **Panel GUID** — the unique instance id. The status endpoint returns it:
  ```bash
  curl -s https://panel.example.org/panel/api/server/status -H "Authorization: Bearer <token>"
  # → {"success":true,"obj":{"panelGuid":"932c80ee-…","panelVersion":"3.12.0",…}}
  ```
- **A local, enabled VLESS inbound** — its `id` is selected in the admin UI later.
- **Subscription base URL** — the address the panel serves subscription links from
  (only needed when the portal delivers subscriptions). It must be **HTTPS**; the only
  plain-HTTP exception is the loopback stand `http://127.0.0.1:2053`.

## 2. Portal configuration

`XUI_PROFILES` is a JSON array of profiles:

```json
[{"id":"office","base":"https://panel.example.org","guid":"932c80ee-4b24-4a14-951f-24449775c137","subBase":"https://sub.example.org/links/"}]
```

- `id` — short, unique profile name.
- `base` — panel base URL.
- `guid` — panel GUID (identity binding).
- `subBase` — subscription base (optional).

Secrets are separate environment variables — never in the JSON, in Git or in `VITE_*`:

```bash
XUI_OFFICE_TOKEN=<admin token>   # XUI_<UPPER_ID>_TOKEN
XUI_OFFICE_KEY=<64 hex>          # independent derivation key for client identity
SUBSCRIPTION_KEY_HEX=<64 hex>    # subscription encryption key
```

Add `"managedToken": true` to a profile to enable the managed (encrypted, rotatable)
token flow instead of the static `XUI_<ID>_TOKEN`. Restart **both** the API and the
worker after changing server configuration.

## 3. Connect the panel in the admin UI

1. **VPN panels** → choose the profile → **Check connection**. The probe reports the
   panel version, the enabled VLESS inbounds and the revocation mode.
2. Pick a **local enabled VLESS inbound**.
3. Set the **provider/group** (the OIDC group allowed access), a **name** and the
   **device limit (1–20)**.
4. **Save**. This enables synchronization — it does **not** issue VPN access (strict mode).

## 4. Grant access

**Users → Details → Assign panel**, choose the panel/group and confirm. The user then
reserves/requests a device under **Devices**; the worker creates/removes the client on
the panel.

## 5. Worker

Run the worker as a separate process — without it queued jobs never execute:

```bash
node dist/cli/xui-worker.js --watch-managed
```

## 6. Revocation semantics

The panel's `restartXrayOnClientDisable` setting decides how removing a client behaves
(measured in PROGRESS §8, B2.15):

- `true` (default) — **global sweep**: the removed device's active session ends via one
  delayed Xray restart; other clients briefly reconnect.
- `false` — **deny-only**: new connections and the subscription die immediately and
  others are untouched, but an already-open session persists until the client reconnects.

The **Check connection** probe reports the live mode as information.

## Security notes

- Secrets live in an external secret store / environment, never in Git, `VITE_*` or the profile JSON.
- Only the loopback stand may use plain HTTP; every other panel and subscription base must be HTTPS.
- The token must be admin scope — `node-sync` cannot delete clients.

See also: [environment.md](./environment.md#managed-3x-ui-profiles-strict),
[outbox.md](./outbox.md#managed-3x-ui),
[PROGRESS §8](./development/PROGRESS.md#8-3x-ui-adapter-research).
