# Connecting a 3X-UI panel

> Русская версия: [Подключение панели 3X-UI](./connecting-xui.ru.md)

How to bring a 3X-UI panel under the portal's management: panel prerequisites,
portal configuration, the admin setup flow, access issuance and the background worker.

## 1. Panel prerequisites

- **3X-UI 3.12.0 or 3.13.0** only. The portal uses REST. On 3.13.0 leave MCP off unless another integration needs it. Check connection displays the setting, not endpoint reachability. Never give an AI client the portal token.
- Create a dedicated **admin** API token in the panel. `node-sync` cannot call `clients/bulkDel`. Reissuing an existing token can invalidate it.
- Read `obj.panelGuid` and `obj.panelVersion` from authenticated `GET <base>/panel/api/server/status`. Include the panel path prefix in `base`. Use a protected HTTP client; do not log the response or token.
- Enable a local VLESS inbound and the subscription service. Set the actual HTTPS subscription path with a trailing slash. The worker expects a base64-encoded single VLESS link as `text/plain`, without redirects.

## 2. Portal configuration

`XUI_PROFILES` is a JSON array of profiles:

```json
[{"id":"office","base":"https://panel.example.org","guid":"932c80ee-4b24-4a14-951f-24449775c137","subBase":"https://sub.example.org/links/"}]
```

- `id` — short, unique profile name.
- `base` — panel base URL.
- `guid` — panel GUID (identity binding).
- `subBase` — required HTTPS subscription base, including the actual path.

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

## 6. Revocation

Deletion denies new connections and invalidates the subscription. With `restartXrayOnClientDisable=true` (default), a delayed Xray restart also interrupts unrelated clients. With `false`, the existing VLESS/TCP stream persisted on 3.12.0 but closed after about two seconds on our stock 3.13.0 stand without dropping the control stream. This is not a guarantee for other cores or transports. The portal never changes this setting.

[Evidence and MCP decision](./development/PROGRESS.md#3130-rest-and-mcp)

## Security notes

- Secrets live in an external secret store / environment, never in Git, `VITE_*` or the profile JSON.
- Only the loopback stand may use plain HTTP; every other panel and subscription base must be HTTPS.
- The token must be admin scope — `node-sync` cannot delete clients.

See also: [environment.md](./environment.md#managed-3x-ui-profiles-strict),
[outbox.md](./outbox.md#managed-3x-ui),
[PROGRESS §8](./development/PROGRESS.md#8-3x-ui-adapter-research).
