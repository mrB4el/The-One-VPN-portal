import { Server, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { subscriptions } from "./portal";
import { useUI } from "../ui";
import { request } from "../api";
import { safeJobError } from "./job-errors";
import { useResource } from "./useResource";

type SlotPanel = {
  name: string;
  backendId: number;
  limit: number;
  used: number;
  devices: { id: number; title: string }[];
  issued?: {
    id: number;
    title: string;
    pending: boolean;
    failed?: boolean;
    revocationError?: string;
  }[];
};
const endpoint = "/api/me/devices";
const load = () => request(endpoint) as Promise<{ panels: SlotPanel[] }>;
export function DeviceSlots({ onIssued }: { onIssued: () => void }) {
  const { t, error } = useUI();
  const [version, refresh] = useState(0);
  const { data, failure } = useResource(load, version);
  const [busy, lock] = useState(false);
  const [feedback, report] = useState("");
  const [problem, notify] = useState("");
  const [watch, setWatch] = useState<number[]>([]);
  useEffect(() => {
    if (!data?.panels?.length) return;
    const pending = data.panels.flatMap((p) => p.devices.map((d) => d.id));
    if (pending.length) setWatch((ids) => [...new Set([...ids, ...pending])]);
  }, [data]);
  useEffect(() => {
    if (!watch.length) return;
    let live = true;
    let attempts = 0;
    let timer = setTimeout(check, 5000);
    async function check() {
      try {
        // Metadata only. A reserved slot disappearing does not prove issuance.
        const { devices } = await subscriptions();
        if (!live) return;
        if (devices.some((d) => watch.includes(d.id) && d.available === true)) {
          onIssued();
          return;
        }
      } catch {
        if (live) report("x_refreshLater");
        return;
      }
      if (++attempts < 12) timer = setTimeout(check, 5000);
      else report("x_refreshLater");
    }
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [watch, onIssued]);
  useEffect(() => {
    const pending = data?.panels?.flatMap(p => p.issued?.filter(d => d.pending && !d.revocationError) ?? []) ?? [];
    if (!pending.length) return;
    let live = true;
    let attempts = 0;
    let timer = setTimeout(check, 5000);
    async function check() {
      try {
        const { panels } = await load();
        if (!live) return;
        if (pending.some(d => !panels.some(p => p.issued?.some(item =>
          item.id === d.id && item.pending && !item.revocationError)))) {
          onIssued();
          return;
        }
        if (++attempts < 12) timer = setTimeout(check, 5000);
        else report("x_refreshLater");
      } catch {
        if (live) report("x_refreshLater");
      }
    }
    return () => { live = false; clearTimeout(timer); };
  }, [data, onIssued]);
  async function change(id: number, title: string, operation: "rotate" | "remove") {
    const label = operation === "rotate" ? "x_rotate" : "x_remove";
    if (busy || !window.confirm(`${t(label)}: ${title}?\n${t("x_irreversible")}`)) return;
    lock(true);
    notify("");
    try {
      await request(`${endpoint}/${id}/${operation}`, { method: "POST" }, true);
      onIssued();
    } catch (e) {
      notify(error(e));
    } finally { lock(false); }
  }
  async function submit(path: string, options: RequestInit) {
    if (busy) return;
    lock(true);
    notify("");
    report("");
    try {
      const result = await request(path, options, true) as { id?: number } | null;
      if (options.method === "POST") {
        const id = result?.id;
        if (id && Number.isSafeInteger(id) && id > 0) setWatch((ids) => [...ids, id]);
      } else {
        setWatch((ids) => ids.filter((id) => path !== `${endpoint}/${id}`));
      }
      report(options.method === "POST" ? "c_reserved" : "c_removed");
      refresh((v) => v + 1);
    } catch (e) {
      notify(error(e));
    } finally {
      lock(false);
    }
  }
  if (failure) return <p role="alert">{error(failure)}</p>;
  if (!data?.panels?.length) return null;
  return (
    <section className="card slots">
      {feedback && <p role="status">{t(feedback)}</p>}
      <h2>{t("x_slots")}</h2>
      <p className="section-intro">{t("x_slotWarning")}</p>
      {problem && <p role="alert">{problem}</p>}
      {data.panels.map((p) => (
        <div className="slot-panel" key={p.backendId}>
          <h3>
            <Server size={19} /> {p.name}{" "}
            <small>
              {p.used} / {p.limit}
            </small>
          </h3>
          <meter
            min={0}
            max={p.limit}
            value={p.used}
            aria-label={`${p.name}: ${t("c_quota")}`}
          />
          {p.used >= p.limit && <small>{t("c_full")}</small>}
          {p.issued?.map(d => {
            const revocationError = d.revocationError
              ? t(safeJobError(d.revocationError) ?? "err_FAILED")
              : undefined;
            return (
              <div className="device" key={d.id}>
                <div>
                  <strong>{d.title}</strong>
                  <small className={`status-label ${d.failed || revocationError ? "issue" : d.pending ? "wait" : "ok"}`}>
                    {t(d.failed || revocationError ? "x_stateFailed" : d.pending ? "x_revoking" : "x_stateReady")}
                  </small>
                </div>
                {revocationError ? <small role="alert">{revocationError}</small> : d.pending ? <small role="status">{t("x_wait")}</small> : <>
                  {d.failed ? <small>{t("x_issueFailed")}</small> :
                    <button className="btn" disabled={busy} onClick={() => void change(d.id, d.title, "rotate")}>{t("x_rotate")}</button>}
                  <button className="btn" disabled={busy} onClick={() => void change(d.id, d.title, "remove")}>{t("x_remove")}</button>
                </>}
              </div>
            );
          })}
          {p.devices.map((d) => (
            <div key={d.id} className="device">
              <div>
                <strong>{d.title}</strong>
                <small className="status-label wait" role="status">{t("x_requestQueued")}</small>
              </div>
              <button
                className="btn"
                disabled={busy}
                onClick={() =>
                  void submit(`${endpoint}/${d.id}`, { method: "DELETE" })
                }
              >
                {t("x_cancel")}
              </button>
            </div>
          ))}
          {p.used < p.limit && (
            <form
              className="toolbar"
              onSubmit={(e) => {
                e.preventDefault();
                const title = String(
                  new FormData(e.currentTarget).get("title") ?? "",
                ).trim();
                if (title)
                  void submit(endpoint, {
                    method: "POST",
                    body: JSON.stringify({ title, backendId: p.backendId }),
                  });
              }}
            >
              <label>
                {t("x_device")}
                <input
                  className="input"
                  placeholder={t("c_placeholder")}
                  name="title"
                  maxLength={64}
                  required
                  disabled={busy}
                />
              </label>
              <button className="btn primary" disabled={busy} title={t("x_addHint")}>
                <Plus size={16} />
                {t("x_add")}
              </button>
            </form>
          )}
        </div>
      ))}
    </section>
  );
}
