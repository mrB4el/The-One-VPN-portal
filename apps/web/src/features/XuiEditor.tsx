import { useState } from "react";
import { request } from "../api";
import { useUI } from "../ui";
import { useResource } from "./useResource";

type Group = { provider: string; group: string };
type Panel = Group & {
  name: string;
  profile: string;
  inboundId: number;
  limit: number;
  enabled: boolean;
  id?: number;
  revision?: string;
};
type Catalog = { panels: Panel[]; profiles: string[]; groups: Group[] };
const endpoint = "/api/admin/xui";
const load = () => request(endpoint) as Promise<Catalog>;
const post = (path: string, data: object) =>
  request(
    endpoint + path,
    { method: "POST", body: JSON.stringify(data) },
    true,
  );
export function XuiEditor({ refresh }: { refresh: () => void }) {
  const { data, failure } = useResource(load);
  const { error, t } = useUI();
  if (failure) return <p role="alert">{error(failure)}</p>;
  if (!data) return <p role="status">{t("loading")}</p>;
  return <Editor catalog={data} refresh={refresh} />;
}
function Editor({
  catalog: { panels, profiles, groups },
  refresh,
}: {
  catalog: Catalog;
  refresh: () => void;
}) {
  const { t, error } = useUI();
  const fresh: Panel = {
    name: "",
    profile: profiles[0] ?? "",
    inboundId: 0,
    limit: 1,
    enabled: true,
    provider: groups[0]?.provider ?? "",
    group: groups[0]?.group ?? "",
  };
  const [draft, set] = useState(fresh);
  const [busy, lock] = useState(false);
  const [message, notify] = useState("");
  const [ports, list] = useState<{ id: number; port: number }[]>();
  function edit(p: Panel) {
    set(p);
    list(undefined);
    notify("");
  }
  async function run(action: () => Promise<void>) {
    lock(true);
    notify("");
    try {
      await action();
    } catch (e) {
      notify(error(e));
    } finally {
      lock(false);
    }
  }
  function probe() {
    list(undefined);
    void run(async () => {
      const { inbounds } = (await post("/probe", {
        profile: draft.profile,
      })) as { inbounds: { id: number; port: number }[] };
      list(inbounds);
      set({
        ...draft,
        inboundId:
          inbounds.find((r) => r.id === draft.inboundId)?.id ??
          inbounds[0]?.id ??
          0,
      });
    });
  }
  function save(p: Panel) {
    void run(async () => {
      await post("", p);
      refresh();
    });
  }
  const index = groups.findIndex(
    (g) => g.group === draft.group && g.provider === draft.provider,
  );
  return (
    <section className="card admin-panel">
      <h2>3X-UI · Strict</h2>
      <p className="notice">{t("x_strict")}</p>
      {panels.map((p) => (
        <div className="toolbar" key={p.id}>
          <strong>{p.name}</strong>
          <span>
            {p.profile} · VLESS #{p.inboundId} · {p.provider} / {p.group}
          </span>
          <button
            className="btn"
            disabled={busy}
            onClick={() => edit({ ...p, enabled: true })}
          >
            {t("x_edit")}
          </button>
          {p.enabled && (
            <button
              className="btn"
              disabled={busy}
              onClick={() => {
                if (window.confirm(t("x_confirmOff")))
                  save({ ...p, enabled: false });
              }}
            >
              {t("x_off")}
            </button>
          )}
        </div>
      ))}
      {message && (
        <p role="alert" className="error-text">
          {message}
        </p>
      )}
      {!profiles.length || !groups.length ? (
        <p>{t("x_setup")}</p>
      ) : (
        <form
          className="query"
          onSubmit={(e) => {
            e.preventDefault();
            if (
              !busy &&
              index >= 0 &&
              ports?.some((r) => r.id === draft.inboundId)
            )
              save(draft);
          }}
        >
          <label>
            {t("x_name")}
            <input
              required
              maxLength={80}
              disabled={busy}
              value={draft.name}
              onChange={(e) => set({ ...draft, name: e.target.value })}
            />
          </label>
          <label>
            {t("x_profile")}
            <select
              disabled={busy}
              value={draft.profile}
              onChange={(e) =>
                edit({ ...draft, profile: e.target.value, inboundId: 0 })
              }
            >
              {profiles.map((id) => (
                <option key={id}>{id}</option>
              ))}
            </select>
          </label>
          <label>
            {t("x_group")}
            <select
              disabled={busy}
              value={index}
              onChange={(e) =>
                set({ ...draft, ...groups[Number(e.target.value)] })
              }
            >
              {groups.map((g, i) => (
                <option key={i} value={i}>
                  {g.provider} / {g.group}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("x_limit")}
            <input
              type="number"
              required
              min={1}
              max={20}
              disabled={busy}
              value={draft.limit || ""}
              onChange={(e) => set({ ...draft, limit: Number(e.target.value) })}
            />
          </label>
          <button className="btn" type="button" disabled={busy} onClick={probe}>
            {t("x_probe")}
          </button>
          {ports &&
            (ports.length ? (
              <label>
                Inbound
                <select
                  value={draft.inboundId}
                  disabled={busy}
                  onChange={(e) =>
                    set({ ...draft, inboundId: Number(e.target.value) })
                  }
                >
                  {ports.map((r) => (
                    <option key={r.id} value={r.id}>
                      VLESS #{r.id} · {r.port}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p role="status">{t("x_none")}</p>
            ))}
          <button
            className="btn primary"
            disabled={busy || !ports?.length || index < 0 || !draft.name.trim()}
          >
            {t("x_save")}
          </button>
          {draft.id && (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => edit(fresh)}
            >
              {t("x_reset")}
            </button>
          )}
        </form>
      )}
    </section>
  );
}
