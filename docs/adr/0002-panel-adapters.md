# ADR-0002 — Multiple VPN panel families

Status: Accepted design, 2026-12-16. Updated 2026-12-24.

The common panel module registry is implemented. Managed 3X-UI supports
monitoring, assignment, device issuance, subscription delivery and verified
revocation by client deletion. swgPanel currently supports read-only access to
existing CSQTT subscriptions; new issuance and active revocation still await a
scoped upstream API.

The portal owns identity, access policy, jobs and audit. Panels own the data
plane. A deployment may use multiple instances of the same or different panels.

| Target | Integration boundary |
| --- | --- |
| swgPanel | First integration. CSQTT only for this adapter in the MVP. |
| 3X-UI (3xui) | Separate adapter; do not assume CSQTT or swgPanel semantics. |
| 3X-UI derivatives | Reuse the adapter for verified compatible API versions. Use a named compatibility profile or separate adapter for differences. |
| Other panels | Register another adapter without changing OIDC or policy logic. |

## Contract and release criteria

- Select the adapter by `Backend.kind`, the instance by `Backend.id`. Scope
  external IDs, credentials, capabilities and sync results to that instance.
- Share a worker for provisioning, subscription retrieval, suspend, resume and
  reconciliation. Keep provider-specific payloads and identifiers inside adapters.
- Require scoped service credentials, never interactive panel passwords. If a
  variant cannot meet this requirement, leave it unsupported.
- Verify capabilities per panel and version. Test idempotent provisioning,
  ownership, retries, revocation of active sessions and denial of reconnects.
  A shared codebase alone does not establish compatibility.
- Do not provision where mandatory revocation cannot be enforced. Report
  unsupported operations explicitly. Track revocation per affected instance;
  never report global success while any required confirmation is missing.
