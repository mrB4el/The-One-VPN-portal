import React, { useCallback } from "react";
import { request } from "../api";
import { useUI } from "../ui";
import { useResource } from "./useResource";

type Reading = {
  enabled?: boolean; online?: number | null; up?: number | null; down?: number | null;
  checkedAt: string; lastSyncedAt: string | null;
};

function traffic(bytes?: number | null) {
  if (bytes == null || !Number.isSafeInteger(bytes) || bytes < 0) return "—";
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) { bytes /= 1024; unit++; }
  return `${Number(bytes.toFixed(2))} ${units[unit]}`;
}

export function Monitor({ id }: { id: number }) {
  const { t, date } = useUI();
  const [tick, reload] = React.useReducer(n => n + 1, 0);
  React.useEffect(() => {
    const refresh = () => { if (!document.hidden) reload(); };
    const timer = window.setInterval(refresh, 60000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  const load = useCallback(() => request("/api/admin/panels/monitor", {
    method: "POST", body: JSON.stringify({ id }),
  }, true) as Promise<Reading>, [id]);
  const { data, failure } = useResource(load, tick);
  if (!data) return failure ? <p role="alert">{t("adm_monitorFailed")}</p> : <span role="status">…</span>;
  return <div className="monitor">
    <strong>{t(data.enabled === undefined ? "adm_apiOk" : data.enabled ? "adm_apiOn" : "adm_inboundOff")}</strong>
    {data.online !== undefined && <div>{t("adm_online")}: {data.online ?? "—"}</div>}
    {(data.up !== undefined || data.down !== undefined) && <div>↑ {traffic(data.up)} · ↓ {traffic(data.down)}</div>}
    <small>{t("adm_sample")}: {date(data.checkedAt)} · {t("adm_auto")}</small>
    <small>{t("adm_synced")}: {data.lastSyncedAt ? date(data.lastSyncedAt) : "—"}</small>
    <small>{t("adm_statsHint")}</small>
  </div>;
}
