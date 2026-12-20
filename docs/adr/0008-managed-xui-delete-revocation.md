# ADR-0008 — Managed 3X-UI revocation by client deletion (admin-scope token)

Status: Accepted, 2026-12-20. Client identity is per-device (`vlessIdentity` anchored on `VpnDevice.id`). Revocation (`runXuiRemoval`) and issue (`runXuiProvision`: `ensureVless` + seal + store) are both implemented and tested. Device reservation enqueues `provision`; assignment no longer issues a client.

## Context

The portal must revoke a user's VPN access so that the removed client's active
connection ends and reconnect is denied, without disrupting unrelated users.

On 3X-UI v3.12.0, `clients/update/:email` with `enable:false` was measured
(B2.8) to leave the subject's active stream alive until a delayed global Xray
restart (~28 s) and then drop unrelated streams too — no selective termination.

A disposable stand (`infra/xui-local/smoke-delete.py`, B2.14) measured the
deletion primitive instead:

- `clients/add` does **not** restart Xray.
- `clients/bulkDel {emails:[…]}` terminates the removed client's active stream in
  ~1 s, denies reconnect immediately, and the old subscription stops resolving.
- Deletion still schedules one delayed `pending_restart` (~25 s) that briefly
  drops other streams, which reconnect automatically with unchanged credentials.

## Decision

1. **One device = one client.** Each registered device is a distinct 3X-UI client.
   Device metadata (OS, owner, title, status, history, limits) lives in the
   portal; the panel holds only the email/credential identity.
2. **Revoke by deletion.** `suspend` for a managed 3X-UI assignment deletes the
   client via `clients/bulkDel` and verifies absence by readback. Reconnect is
   denied and the old subscription dies. This is the revocation primitive, not
   `enable:false`.
3. **Unblock requires re-provisioning.** A deleted client is gone, so `resume`
   is a fresh `provision` with a new UUID — old credentials are never restored.
4. **Admin-scope token.** The restricted `node-sync` scope cannot delete on
   3.12.0 (`clients/del/:email` → 404, `clients/bulkDel` → 403). The managed
   worker therefore uses an admin-scope API token. This is accepted because a
   fork/patch of a third-party panel is out of scope.

## Consequences and trade-offs

- Wider token blast radius: a leaked admin token can add, change and delete any
  client, not just the ones the worker owns. Mitigations: the token is stored
  only in server environment, is validated on startup, is never logged, and the
  worker's pre-dispatch check re-verifies ownership, version, policy, group and
  panel identity before each delete. The panel remains a dedicated,
  operator-configured instance — not shared with other tenants.
- The delayed global restart is an accepted, self-healing disruption (a few
  seconds for other users, auto-reconnect). Deletions are rare (offboarding,
  device removal). Recorded as a known limitation, not hidden as success.
- Version pin: the adapter already pins 3.12.0; the delete route and scope
  requirement are re-verified before a release bump.

## Acceptance checks

- Adapter `deleteClient` posts `clients/bulkDel` and confirms absence by readback;
  idempotent when the client is already gone.
- Worker `suspend` for `3xui` deletes (not `enable:false`) and marks the
  assignment disabled only after readback confirms removal; audit records the
  delete.
- Unit + integration tests cover: delete readback, idempotency, email mismatch,
  network-loss-then-readback, and the removal of the `XUI_REVOCATION_UNVERIFIED`
  gate for the delete path only.
