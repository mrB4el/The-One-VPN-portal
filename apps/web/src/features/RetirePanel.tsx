import { useState } from "react";
import { request } from "../api";
import { useUI } from "../ui";

/** Archives a used connection. Unverified keys need a second, explicit decision. */
export function RetirePanel({ id, revision, name, onDone }:
  { id: number; revision: string; name: string; onDone: () => void }) {
  const { t, error } = useUI();
  const [busy, setBusy] = useState(false);
  const [unverified, setUnverified] = useState(0);
  const [problem, setProblem] = useState<string>();

  async function retire() {
    if (!unverified && !window.confirm(t("x_retireConfirm", { name }))) return;
    setBusy(true);
    setProblem(undefined);
    try {
      const result = await request("/api/admin/xui/retire", {
        method: "POST", body: JSON.stringify({ id, revision, acceptUnverified: unverified > 0 }),
      }, true) as { retired: boolean; unverified: number };
      if (result.retired) onDone();
      else setUnverified(result.unverified);
    } catch (e) {
      setProblem(error(e));
    } finally {
      setBusy(false);
    }
  }

  return <>
    <button type="button" className="btn" disabled={busy} onClick={retire}>
      {t(unverified ? "x_retireAnyway" : "x_retire")}
    </button>
    {unverified > 0 && <p role="alert" className="notice">{t("x_retireUnverified", { count: unverified })}</p>}
    {problem && <p role="alert" className="error-text">{problem}</p>}
  </>;
}
