import { useState } from "react";
import { request } from "../api";
import { useUI } from "../ui";

type Observation = { panel: string; member: string };

/** One explicit read-only comparison with the panel. Not a proof of revocation. */
export function DeviceCheck({ deviceId, backendId }: { deviceId: number; backendId: number }) {
  const { t, error } = useUI();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Observation>();
  const [problem, setProblem] = useState<string>();

  async function check() {
    setBusy(true);
    setResult(undefined);
    setProblem(undefined);
    try {
      setResult(await request("/api/admin/panels/observe-device", {
        method: "POST", body: JSON.stringify({ deviceId, backendId }),
      }, true) as Observation);
    } catch (e) {
      setProblem(error(e));
    } finally {
      setBusy(false);
    }
  }

  return <>
    <button className="btn" disabled={busy} onClick={check}>{t("chk_button")}</button>
    <span role="status">
      {result && <> {t("chk_panel_" + result.panel)}</>}
      {result && result.member !== "not_applicable" && <> · {t("chk_member_" + result.member)}</>}
      {problem && <> {problem}</>}
    </span>
  </>;
}
