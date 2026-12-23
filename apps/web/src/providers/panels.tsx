import type { ComponentType } from "react";
import { XuiEditor } from "../features/XuiEditor";
import { useUI } from "../ui";

type EditorProps = { refresh: () => void };
interface PanelUI {
  kind: string;
  Editor?: ComponentType<EditorProps>;
  warning?: string;
  errors?: ReadonlyMap<string, string>;
}
const panels: PanelUI[] = [{
  kind: "3xui",
  Editor: XuiEditor,
  warning: "adm_panelWarning",
  errors: new Map([
    ["XUI_SUB_UNVERIFIED", "c_unverified"],
    ["XUI_REVOCATION_UNVERIFIED", "c_strictRefusal"],
  ]),
}];

export function PanelEditors(props: EditorProps) {
  return <>{panels.map(({ kind, Editor }) => Editor && <Editor key={kind} {...props} />)}</>;
}

export function PanelWarnings({ inventory }: { inventory: readonly { kind: string }[] }) {
  const { t } = useUI();
  return <>{panels.map(({ kind, warning }) => warning && inventory.some(p => p.kind === kind) &&
    <p key={kind} className="notice">{t(warning)}</p>)}</>;
}

export function panelJobError(code: string) {
  for (const panel of panels) {
    const key = panel.errors?.get(code);
    if (key) return key;
  }
  return "adm_yes";
}
