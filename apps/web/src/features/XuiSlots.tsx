import { useState } from "react";
import { useUI } from "../ui";
import { request } from "../api";
import { useResource } from "./useResource";

type SlotPanel = {
  name: string;
  backendId: number;
  limit: number;
  used: number;
  devices: { id: number; title: string }[];
};
const endpoint = "/api/me/xui-devices";
const load = () => request(endpoint) as Promise<{ panels: SlotPanel[] }>;
export function XuiSlots() {
  const { t, error } = useUI();
  const [version, refresh] = useState(0);
  const { data, failure } = useResource(load, version);
  const [busy, lock] = useState(false);
  const [problem, notify] = useState("");
  async function submit(path: string, options: RequestInit) {
    if (busy) return;
    lock(true);
    notify("");
    try {
      await request(path, options, true);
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
    <section className="card">
      <h2>{t("x_slots")}</h2>
      <p className="notice">{t("x_slotWarning")}</p>
      {problem && <p role="alert">{problem}</p>}
      {data.panels.map((p) => (
        <div key={p.backendId}>
          <h3>
            {p.name} · {p.used}/{p.limit}
          </h3>
          {p.devices.map((d) => (
            <div key={d.id} className="device">
              <strong>{d.title}</strong>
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
                <input name="title" maxLength={64} required disabled={busy} />
              </label>
              <button className="btn" disabled={busy}>
                {t("x_add")}
              </button>
            </form>
          )}
        </div>
      ))}
    </section>
  );
}
