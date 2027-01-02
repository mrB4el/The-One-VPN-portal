# Connecting a 3X-UI panel

### Remove a connection

Disable it first. Removal permanently deletes only the connection from the portal, not its profile or remote server. Any assignment, device or job (including historical records) blocks removal. Disabling does not revoke keys. Audit events remain.

### Recover an unavailable profile

For a verified LucX profile used only for CSQTT, leave the subscription URL blank. Otherwise supply the actual subscription directory, not just the host. A root-only subscription URL used to pass registration but fail when reloaded.

Under VPN panels → Server profiles, remove an unused portal profile after confirming its ID. This clears both stored secrets locally; it does not revoke the upstream token or delete clients. Review unused tokens separately in the panel. Environment profiles and profiles referenced by any connection (including disabled) are protected. Refresh before registering the same ID again. Do not retry a write blindly after a lost response.

> Русская версия: [Подключение панели 3X-UI](./connecting-xui.ru.md)

How to bring a 3X-UI panel under the portal's management: panel prerequisites,
portal configuration, the admin setup flow, access issuance and the background worker.

## 1. Panel prerequisites

- **3X-UI 3.12.0 or 3.13.0** only. The portal uses REST. On 3.13.0 leave MCP off unless another integration needs it. Check connection displays the setting, not endpoint reachability. Never give an AI client the portal token.
- Create a dedicated **admin** API token in the panel. `node-sync` cannot call `clients/bulkDel`. Reissuing an existing token can invalidate it.
- For environment profiles only, read `obj.panelGuid` and `obj.panelVersion` from authenticated `GET <base>/panel/api/server/status`. Include the panel path prefix in `base`. Use a protected HTTP client; do not log the response or token.
- Enable a local VLESS inbound and the subscription service. Set the actual HTTPS subscription path with a trailing slash. The worker expects a base64-encoded single VLESS link as `text/plain`, without redirects.

## Add a panel in the portal

With the worker enabled (`COMPOSE_PROFILES=xui`) and an existing profile, no additional Coolify variables are needed. For a first installation with `XUI_PROFILES=[]`, use the updated Compose file, set `XUI_PORTAL_PROFILES=true` for migration, API and worker, and provision a stable `SUBSCRIPTION_KEY_HEX`. Keep this setup enabled and back up the key separately from PostgreSQL.

1. As ADMIN open **VPN panels → Add 3X-UI profile**. Enter a unique ID (`office_east`), the HTTPS panel base including its prefix **without `/panel`**, the HTTPS links directory **without a client ID**, and a dedicated admin token. Use public DNS names; private networks and IP literals require operator configuration instead.
2. **Verify and save** checks the version, GUID and inventory. The portal generates a per-panel key. The addresses, key and token are encrypted in PostgreSQL. Verify the links path carefully: the subscription itself is tested only during issuance. Addresses cannot be edited in place. Use **Rotate token** for credentials.
3. For the selected new profile enter a display name, choose the group, check connectivity, select one enabled local VLESS inbound, set the device limit and save. Adding a profile alone grants no access. Each panel has its own assignments and quota. Repeat with a different GUID and base (64 profiles total).

## 2. Environment configuration (alternative)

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
4. **Save and enable** starts one-time provisioning. Profile registration alone does not grant access.

## 4. Grant access

On a new assignment the worker processes existing employees in batches of 16. Active or provisioning USER accounts eligible under any selected group receive one initial device within quota. Blocks and directory state are rechecked. No sign-in is required. Previously configured panels and cancelled devices are not backfilled. Later users still reserve their own device.

## 5. Worker

Run the worker as a separate process — without it queued jobs never execute:

```bash
node dist/cli/xui-worker.js --watch-managed
```

## 6. Revocation

Deletion denies new connections and invalidates the subscription. With `restartXrayOnClientDisable=true` (default), a delayed Xray restart also interrupts unrelated clients. With `false`, the existing VLESS/TCP stream persisted on 3.12.0 but closed after about two seconds on our stock 3.13.0 stand without dropping the control stream. This is not a guarantee for other cores or transports. The portal never changes this setting.

[Evidence and MCP decision](./development/PROGRESS.md#3130-rest-and-mcp)

## LucX-UI: CSQTT and AmneziaWG 3.1

Last tested: `3.13.5-lucx.435`. Other `x.y.z-lucx.N` builds can work. Check connection validates inventory and, for untested builds, the client list. This does not prove issuance or revocation. LucX components and CSQTT are distributed under PolyForm Noncommercial 1.0.0 terms; confirm that your organisation has the required rights before production use.

1. Install LucX-UI `v3.13.5-lucx.435`, enable HTTPS, and create a dedicated admin token. Keep the panel behind its normal access controls.
2. Register the HTTPS panel base without `/panel` and the AWG links base. For local VLESS use the separate HTTPS subscription base in LucX services. AWG 3.0 and 3.1 are supported. Remote targets are read-only.
3. For AWG3.1 set the links base to the LucX `/awg/` path (for example `https://vpn.example.org/awg/`). The portal downloads `<links_base><subId>?inboundId=<id>`, verifies the private key matches the device client, requires AWG 3.1 fields, and stores the verified `.conf` encrypted; the owner gets a downloadable config. For CSQTT the portal reads the member API list and requires exactly one active member matching the device email and a unique `csqtt://` link. The ordinary links subscription is never used for CSQTT. The CSQTT member API must be reachable over HTTPS from the portal; its client list uses the key in `x-api-key`.
4. **CSQTT Native (1.11+):** with no Member API configured, check the connection, choose a local CSQTT Native inbound, review groups and confirm the warning before enabling. Requires an admin token. This starts rollout to eligible existing employees. Two matching client samples must differ from the stable shared inbound link. This does not prove uniqueness or active membership. Explicit removal frees the device slot once the panel confirms absence. The owner can reserve a new device. The old key may still work: the failed revocation and its identity remain for review. Verify manually. Older failed removals are rechecked read-only. Rotation does not issue a replacement on absence alone. To confirm removals automatically, configure the CSQTT web panel (`webPath` behind the LucX site with publicly trusted HTTPS, using its panel password) in **LucX services → CSQTT panel verification URL / password**. The portal rejects self-signed direct `:46002` URLs. With verification configured, removal is complete only when both the LucX client and CSQTT member are absent.
5. **Strict:** For automatic CSQTT credentials install the [read-only proxy](../infra/lucx/csqtt-member.nginx.conf) on the same LucX HTTPS host and port. Replace the documentation IP with the API and worker egress allowlist. nginx and CSQTT must share loopback. Never publish port 46002. Select automatic key in LucX services. The key is read from the sole local CSQTT inbound per request, never stored and sent only to same-origin `/csqtt-member/api/clients`. Alternatively provide the legacy manual HTTPS URL and key.
6. Strict CSQTT issuance may stay pending until LucX member synchronisation publishes the personal link; an unverifiable or shared link is never delivered. Group and block checks are re-evaluated on each retry. Removal confirms the client is absent from the panel client list (and, for CSQTT, that the member link is gone).

## Security notes

- For environment profiles, secrets live in an external secret store / environment, never in Git, `VITE_*` or the profile JSON.
- Only the loopback stand may use plain HTTP; every other panel and subscription base must be HTTPS.
- The token must be admin scope — `node-sync` cannot delete clients.

See also: [environment.md](./environment.md#managed-3x-ui-profiles-strict),
[outbox.md](./outbox.md#managed-3x-ui),
[PROGRESS §8](./development/PROGRESS.md#8-3x-ui-adapter-research).