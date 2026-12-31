import { useCallback, useState } from "react";
import { request, type ActionResponse } from "../api";
import { useUI } from "../ui";
import { useResource } from "./useResource";

type Option = { backendId: number; revision: string; name: string; group: string; restoreVersion?: number };

export function AssignPanel({ id, name, busy, lock, cancel, done }: {
  id: number;
  name: string;
  busy: boolean;
  lock: (busy: boolean) => void;
  cancel: () => void;
  done: (response: ActionResponse) => void;
}) {
  const { t, error } = useUI();
  const path = `/api/admin/panels/assignments/${id}`;
  const load = useCallback(() => request(path) as Promise<{ panels: Option[] }>, [path]);
  const { data, failure } = useResource(load);
  const [chosen, choose] = useState<Option>();
  const [problem, setProblem] = useState<string>();

  async function submit() {
    if (!chosen || busy || problem) return;
    lock(true);
    try {
      const { backendId, revision } = chosen;
      const result = await request(path, {
        method: "POST", body: JSON.stringify({ backendId, revision, restoreVersion: chosen.restoreVersion }),
      }, true) as ActionResponse & { backendId: number };
      if (result?.userId !== id || result.backendId !== backendId || result.jobsEnqueued !== 0)
        throw new Error();
      done(result);
    } catch (e) {
      setProblem(error(e));
    } finally {
      lock(false);
    }
  }

  return <section aria-label={t("c_assignPanel")} role={chosen ? "alertdialog" : "region"}>
    {chosen ? <>
      <strong>#{id} · {name} → #{chosen.backendId} · {chosen.name} · {chosen.group}</strong>
      <p>{t("c_strictAssign")}</p>
      {chosen.restoreVersion !== undefined && <p>{t("c_restoreAssignment")}</p>}
      {problem ? <p role="alert">{problem} {t("c_checkAssign")}</p> :
        <button className="btn primary" disabled={busy} onClick={submit}>{t("adm_confirm")}</button>}
    </> : failure ? <p role="alert">{error(failure)}</p> : !data ?
      <p role="status">{t("loading")}</p> : !data.panels.length ?
      <p>{t("c_noOptions")}</p> : data.panels.map(panel =>
        <button className="btn" key={panel.backendId} onClick={() => choose(panel)}>
          {panel.name} · {panel.group}
        </button>)}
    <button className="btn" disabled={busy} onClick={cancel}>{t("cancel")}</button>
  </section>;
}
