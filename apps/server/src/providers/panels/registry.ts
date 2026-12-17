import { ApiError } from "../../errors.js";
import { createRegistry } from "../registry.js";

export type SuspensionRequest = Readonly<{
  externalId: string;
  idempotencyKey: string;
  version: number;
  signal?: AbortSignal;
}>;
export interface PanelAdapter {
  /** Fresh panel observation, not the response to a mutation. */
  inspectSuspension?(request: SuspensionRequest): Promise<{
    disabled: boolean;
    activeSessions: number;
    reconnectDenied: boolean;
  }>;
  suspend?(
    request: SuspensionRequest,
  ): Promise<{ status: "pending" | "disabled" }>;
}

/** Internal dispatch only. A disabled account does not prove session termination. */
export function createPanelRegistry(
  entries: readonly {
    id: number;
    kind: string;
    baseUrl?: string;
    credentialsRef?: string;
  }[],
  factories: ReadonlyMap<string, (backendId: number) => PanelAdapter>,
) {
  const registry = createRegistry(entries, factories);
  const instances = new Map(
    entries.map(({ id, kind, baseUrl, credentialsRef }) => [
      id,
      { kind, baseUrl, credentialsRef },
    ]),
  );
  return {
    matches(entry: {
      id: number;
      kind: string;
      baseUrl: string;
      credentialsRef: string;
    }) {
      const registered = instances.get(entry.id);
      return (
        registered?.kind === entry.kind &&
        registered.baseUrl === entry.baseUrl &&
        registered.credentialsRef === entry.credentialsRef
      );
    },
    async inspectSuspension(id: number, request: SuspensionRequest) {
      const panel = registry.get(id);
      if (!panel.inspectSuspension)
        throw new ApiError(
          "BACKEND_UNSUPPORTED",
          "Revocation proof unavailable",
          501,
        );
      return panel.inspectSuspension(request);
    },
    async suspend(
      id: number,
      request: Parameters<NonNullable<PanelAdapter["suspend"]>>[0],
    ) {
      const panel = registry.get(id);
      if (!panel.suspend)
        throw new ApiError(
          "BACKEND_UNSUPPORTED",
          "Suspension not supported",
          501,
        );
      return panel.suspend(request);
    },
  };
}
