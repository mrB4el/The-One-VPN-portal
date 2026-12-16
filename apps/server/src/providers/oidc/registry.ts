import type { Logger } from "pino";
import { createRegistry } from "../registry.js";
import { createOidcService, type OidcConfig } from "./client.js";

export function createOidcRegistry(
  entries: readonly {id: string; kind: string; config: OidcConfig}[], logger: Logger,
) {
  const configs = new Map<string, OidcConfig>();
  const issuers = new Set<string>();
  for (const {id, config} of entries) {
    // Never let two policy sources claim the same (issuer, subject) namespace.
    if (issuers.has(config.oidcIssuerUrl)) throw new Error("Duplicate OIDC issuer");
    issuers.add(config.oidcIssuerUrl);
    configs.set(id, {...config, id});
  }
  return createRegistry(entries, new Map([
    ["generic", (id: string) => createOidcService(configs.get(id)!, logger)],
  ]));
}
