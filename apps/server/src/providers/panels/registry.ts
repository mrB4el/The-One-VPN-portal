import { ApiError } from "../../errors.js";
import { createRegistry } from "../registry.js";

export interface PanelAdapter {
  suspend?(request: Readonly<{
    externalId: string;
    idempotencyKey: string;
    version: number;
  }>): Promise<{status: "pending" | "disabled"}>;
}

/** Internal dispatch only. A disabled account does not prove session termination. */
export function createPanelRegistry(
  entries: readonly {id: number; kind: string}[],
  factories: ReadonlyMap<string, (backendId: number) => PanelAdapter>,
) {
  const registry = createRegistry(entries, factories);
  return {
    async suspend(id: number, request: Parameters<NonNullable<PanelAdapter["suspend"]>>[0]) {
      const panel = registry.get(id);
      if (!panel.suspend) throw new ApiError("BACKEND_UNSUPPORTED", "Suspension not supported", 501);
      return panel.suspend(request);
    },
  };
}
