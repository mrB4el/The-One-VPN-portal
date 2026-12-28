import type { ComponentType } from "react";
import { XuiEditor } from "../features/XuiEditor";
import { safeJobError } from "../features/job-errors";
import { useUI } from "../ui";

type EditorProps = { refresh: () => void };
export interface PanelUI {
  kind: string;
  Editor?: ComponentType<EditorProps>;
  warning?: string;
  errors?: ReadonlyMap<string, string>;
}

// Registration is static and bundled into the SPA. Duplicate kinds are refused;
// shared pages only see these capability-based components, never provider fields.
export function createPanelUI(entries: readonly PanelUI[]) {
  const panels: PanelUI[] = [];
  const seen = new Set<string>();
  for (const panel of entries) {
    const kind = panel.kind;
    if (!kind.trim() || kind !== kind.trim() || seen.has(kind)) {
      throw new Error("Invalid or duplicate panel UI registration");
    }
    seen.add(kind);
    panels.push(panel);
  }
  const Editors = (props: EditorProps) => (
    <>{panels.map(({ kind, Editor }) => Editor && <Editor key={kind} {...props} />)}</>
  );
  const Warnings = ({ inventory }: { inventory: readonly { kind: string }[] }) => {
    const { t } = useUI();
    return <>{panels.map(({ kind, warning }) =>
      warning && inventory.some(panel => panel.kind === kind) &&
      <p key={kind} className="notice">{t(warning)}</p>)}</>;
  };
  // Provider error codes are expected to be namespaced; collisions are registration defects.
  const jobError = (code: string) => {
    for (const panel of panels) {
      const key = panel.errors?.get(code);
      if (key) return key;
    }
    return safeJobError(code) ?? "adm_error";
  };
  return { Editors, Warnings, jobError };
}

const builtin = createPanelUI([{
  kind: "3xui",
  Editor: XuiEditor,
  warning: "adm_panelWarning",
  errors: new Map([
    ["XUI_SUB_UNVERIFIED", "c_unverified"],
    ["XUI_REVOCATION_UNVERIFIED", "c_strictRefusal"],
  ]),
}]);
export const PanelEditors = builtin.Editors;
export const PanelWarnings = builtin.Warnings;
export const panelJobError = builtin.jobError;
