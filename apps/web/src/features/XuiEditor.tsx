import { useState } from "react";
import { ApiClientError, request } from "../api";
import { useUI } from "../ui";
import { useResource } from "./useResource";

function profileFields(form:HTMLFormElement) {
  const fields:Record<string,FormDataEntryValue|boolean>=Object.fromEntries([...new FormData(form)].filter(([,v])=>v!==""));
  if(fields.autoMember) {
    fields.autoMember=true;
    delete fields.memberBase;
    delete fields.memberKey;
  }
  return fields;
}

type Group = { provider: string; group: string };
type Panel = Group & {
  accessGroups?: Group[];
  name: string;
  profile: string;
  inboundId: number;
  protocol?: string;
  native?: true;
  limit: number;
  enabled: boolean;
  id?: number;
  revision?: string;
};
type Target = { id: string; revision: string | null; editable?: boolean; unavailable?: boolean };
type Catalog = { canRegister?: boolean; panels: Panel[]; profiles: string[]; groups: Group[]; targets?: Target[] };
const endpoint = "/api/admin/xui";
const load = () => request(endpoint) as Promise<Catalog>;
const post = (path: string, data: object) =>
  request(
    endpoint + path,
    { method: "POST", body: JSON.stringify(data) },
    true,
  );
export function XuiEditor({ refresh }: { refresh: () => void }) {
  const [created, select] = useState("");
  const [generation, reload] = useState(0);
  const { data, failure } = useResource(load, generation);
  const { error, t } = useUI();
  if (failure) return <p role="alert">{error(failure)}</p>;
  if (!data) return <p role="status">{t("loading")}</p>;
  return <Editor catalog={data} refresh={refresh} created={created} onRegistered={id => {
    select(id);
    reload(n => n + 1);
  }} />;
}
function Editor({
  catalog: { panels, profiles, groups, targets = [], canRegister },
  refresh, created, onRegistered,
}: {
  created: string;
  onRegistered: (id: string) => void;
  catalog: Catalog;
  refresh: () => void;
}) {
  const { t, error } = useUI();
  const fresh: Panel = {
    name: "",
    profile: profiles.includes(created) ? created : profiles[0] ?? "",
    inboundId: 0,
    protocol: undefined,
    limit: 1,
    enabled: true,
    provider: groups[0]?.provider ?? "",
    group: groups[0]?.group ?? "",
    accessGroups: groups[0] ? [groups[0]] : [],
  };
  const [adding, add] = useState(false);
  const [draft, set] = useState(fresh);
  const [renaming, rename] = useState<number>();
  const [connecting, connect] = useState<string>();
  const [busy, lock] = useState(false);
  const [message, notify] = useState("");
  const [services,setServices]=useState<string>();
  type Listener = { id:number; port:number; protocol?:string; native?:true; remark?:string; reason?:"remote"|"unsupported"|"member"|"subscription"|"disabled" };
  type Report = { inventory?: Listener[]; version: string; total: number; inbounds: Listener[]; revocationIsolation?: boolean; mcpEnabled?: boolean };
  const [report, list] = useState<Report>();
  const ports = report?.inbounds;
  const native = ports?.find(r=>r.id===draft.inboundId && r.protocol===draft.protocol)?.native;
  const listeners: Listener[] = report?.inventory ?? ports ?? [];
  function edit(p: Panel) {
    rename(undefined);
    set({ ...p, accessGroups: p.accessGroups ?? [{ provider: p.provider, group: p.group }] });
    list(undefined);
    notify("");
  }
  async function run(action: () => Promise<void>) {
    lock(true);
    notify("");
    try {
      await action();
    } catch (e) {
      const reasons = { XUI_AUTH: "x_auth", XUI_SCOPE: "x_scope", XUI_PANEL: "x_identity",
        XUI_VERSION: "x_version", XUI_NETWORK: "x_network", XUI_HTTP: "x_response", XUI_RESPONSE: "x_response" } as const;
      const reason = e instanceof ApiClientError && Object.hasOwn(reasons, e.message)
        ? reasons[e.message as keyof typeof reasons] : undefined;
      notify(reason ? t(reason) : error(e));
    } finally {
      lock(false);
    }
  }
  function probe() {
    list(undefined);
    void run(async () => {
      const result = (await post("/probe", {
        profile: draft.profile,
      })) as Report;
      const { inbounds } = result;
      list(result);
      set({
        ...draft,
        protocol:
          inbounds.find((r) => r.id === draft.inboundId && r.protocol === draft.protocol)?.protocol ??
          inbounds.find((r) => r.id === draft.inboundId)?.protocol ?? inbounds[0]?.protocol,
        inboundId:
          inbounds.find((r) => r.id === draft.inboundId && r.protocol === draft.protocol)?.id ??
          (draft.id ? 0 : inbounds[0]?.id) ??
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
  const previous = panels.find(p => p.id === draft.id && p.profile === draft.profile && p.protocol === draft.protocol);
  const missing = previous && ports && !ports.some(r => r.id === previous.inboundId && r.protocol === previous.protocol);
  const selectedGroups = draft.accessGroups ?? [{ provider: draft.provider, group: draft.group }];
  const selected = (group: Group) => selectedGroups.some(
    value => value.provider === group.provider && value.group === group.group,
  );
  const groupKey = (group: Group) => `${group.provider}\0${group.group}`;
  const groupLabel = (group: Group) =>
    group.provider === "*" && group.group === "All"
      ? t("x_groupAll")
      : `${group.provider} / ${group.group}`;
  function toggleGroup(group: Group, enabled: boolean) {
    const next = enabled
      ? [...new Map([...selectedGroups, group].map(value => [groupKey(value), value])).values()]
      : selectedGroups.filter(value => groupKey(value) !== groupKey(group));
    const first = next[0];
    set({
      ...draft,
      provider: first?.provider ?? draft.provider,
      group: first?.group ?? draft.group,
      accessGroups: next,
    });
  }
  return (
    <section className="card admin-panel panel-editor">
      <h2>3X-UI · Strict / Native</h2>
      <p className="notice">{t("x_strict")}</p>
      <ol className="workflow" aria-label={t("x_workflow")}>
        <li>{t("x_stepProfile")}</li>
        <li>{t("x_stepInbound")}</li>
        <li>{t("x_stepPolicy")}</li>
      </ol>
      {canRegister && (!adding ? <button className="btn" type="button" disabled={busy}
        onClick={() => { notify(""); connect(undefined); add(true); }}>{t("x_addPanel")}</button> :
        <form className="query" autoComplete="off" onSubmit={event => {
          event.preventDefault();
          if (busy) return;
          const form = event.currentTarget;
          const data = profileFields(form);
          const token = form.elements.namedItem("token") as HTMLInputElement;
          token.value = "";
          (form.elements.namedItem("memberKey") as HTMLInputElement).value="";
          void run(async () => {
            const result = await post("/profiles", data) as { id: string; activationPending?: boolean };
            if (result.activationPending || result.id !== data.id) {
              notify(t("x_activationPending"));
              return;
            }
            form.reset();
            add(false);
            onRegistered(result.id);
          });
        }}>
          <p className="notice">{t("x_addHint")}</p>
          <p className="notice">{t("x_protocols")}</p>
          <label>{t("x_profileId")}<input name="id" required disabled={busy} maxLength={32}
            pattern="[a-z][a-z0-9_]{0,31}" placeholder="office_east" /></label>
          <label>{t("x_panelBase")}<input name="base" type="url" required disabled={busy}
            maxLength={512} placeholder="https://panel.example.org/prefix/" spellCheck={false} /></label>
          <label>{t("x_linksBase")}<input name="subBase" type="url" required disabled={busy}
            maxLength={1800} placeholder="https://vpn.example.org/sub/" spellCheck={false} /></label>
          <label><input type="checkbox" name="autoMember" disabled={busy}/>{t("x_autoMember")}</label>
          <label>{t("x_memberBase")}<input name="memberBase" type="url" disabled={busy}
            maxLength={512} placeholder="https://vpn.example.org/" spellCheck={false} /></label>
          <label>{t("x_memberKey")}<input name="memberKey" type="password" disabled={busy}
            maxLength={256} autoComplete="new-password" /></label>
          <label>{t("x_token")}<input name="token" type="password" required disabled={busy}
            maxLength={256} autoComplete="new-password" /></label>
          <button type="submit" className="btn primary" disabled={busy}>{t("x_verifySave")}</button>
          <button type="button" className="btn" disabled={busy} onClick={() => add(false)}>{t("x_cancelName")}</button>
        </form>)}
      {targets.map(({ id, revision, unavailable, editable }) => (
        <div className="toolbar panel-row" key={id}>
          <strong>{id}</strong>
          {editable && revision && !unavailable && <button type="button" className="btn" disabled={busy}
            onClick={()=>{connect(undefined);setServices(services===id ? undefined:id);}}>{t("x_services")}</button>}
          {editable && services===id && revision && !unavailable && <form className="query" autoComplete="off" onSubmit={event=>{
            event.preventDefault();
            if(busy) return;
            const form=event.currentTarget;
            const fields=profileFields(form);
            form.reset();
            void run(async()=>{
              const result=await post("/services",{profile:id,revision,...fields}) as {activationPending?:boolean};
              list(undefined);setServices(undefined);
              if(result.activationPending) notify(t("x_activationPending"));
              else onRegistered(id);
            });
          }}>
            <p>{t("x_serviceHint")}</p>
            <label><input type="checkbox" name="autoMember" disabled={busy}/>{t("x_autoMember")}</label>
          <label>{t("x_memberBase")}<input type="url" name="memberBase" disabled={busy} maxLength={512}/></label>
            <label>{t("x_memberKey")}<input type="password" name="memberKey" autoComplete="new-password" disabled={busy} maxLength={256}/></label>
            <label>{t("x_vlessBase")}<input type="url" name="vlessBase" disabled={busy} maxLength={512}/></label>
            <button className="btn primary" disabled={busy}>{t("x_verifySave")}</button>
          </form>}
          {unavailable ? <span role="alert">{t("x_tokenUnavailable")}</span> : connecting !== id ? (
            <button type="button" className="btn" disabled={busy} onClick={() => { notify(""); connect(id); }}>
              {t(revision ? "x_rotateToken" : "x_connect")}
            </button>
          ) : (
            <form className="toolbar" onSubmit={event => {
              event.preventDefault();
              if (busy) return;
              const form = event.currentTarget;
              const token = String(new FormData(form).get("token") ?? "");
              form.reset();
              void run(async () => {
                const result = await post("/token", {profile: id, revision, token}) as {activationPending?: boolean};
                connect(undefined);
                if (result.activationPending) {
                  notify(t("x_activationPending"));
                  return;
                }
                refresh();
              });
            }}>
              <label>{t("x_token")}<input type="password" name="token" autoComplete="new-password"
                disabled={busy} required maxLength={256} /></label>
              <button className="btn primary" disabled={busy}>{t("x_verifySave")}</button>
              <button type="button" className="btn" disabled={busy} onClick={() => connect(undefined)}>{t("x_cancelName")}</button>
            </form>
          )}
        </div>
      ))}
      {panels.map((p) => (
        <div className="toolbar panel-row" key={p.id}>
          {renaming === p.id ? (
            <form className="toolbar" onSubmit={e => {
              e.preventDefault();
              const name = String(new FormData(e.currentTarget).get("panelName") ?? "").trim();
              if (!busy && name) void run(async () => {
                await post("/rename", { id: p.id, revision: p.revision, name });
                rename(undefined);
                refresh();
              });
            }}>
              <label>{t("x_name")}<input name="panelName" required maxLength={80} pattern=".*\S.*"
                defaultValue={p.name} disabled={busy} /></label>
              <button className="btn primary" disabled={busy}>{t("x_saveName")}</button>
              <button type="button" className="btn" disabled={busy} onClick={() => rename(undefined)}>{t("x_cancelName")}</button>
            </form>
          ) : <><strong>{p.name}</strong>
            {profiles.length > 0 && <button className="btn" disabled={busy} onClick={() => { notify(""); rename(p.id); }}>{t("x_rename")}</button>}
          </>}
          <span className="panel-state" data-enabled={p.enabled}>{t(p.enabled ? "x_enabled" : "x_disabled")}</span>
          <span className="panel-meta">
            {p.profile} · {p.protocol ?? "VLESS"}{p.native ? " Native" : ""} #{p.inboundId} · {(p.accessGroups ?? [p]).map(groupLabel).join(", ")}
          </span>
          <button
            className="btn"
            disabled={busy || !profiles.length || !groups.length}
            onClick={() => edit({ ...p, enabled: true })}
          >
            {t("x_edit")}
          </button>
          {p.enabled && profiles.length > 0 && (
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
      {!profiles.length ? (
        <p>{t(canRegister ? "x_addHint" : targets.length ? "x_pending" : "x_setup")}</p>
      ) : (
        <form
          className="query"
          onSubmit={(e) => {
            e.preventDefault();
            if (
              !busy &&
              selectedGroups.length > 0 &&
              ports?.some((r) => r.id === draft.inboundId && r.protocol === draft.protocol) &&
                            (!native || new FormData(e.currentTarget).has("native"))
                          ) save({...draft,native});
          }}
        >
          <h3>{t("x_configurePanel")}</h3>
          <p className="muted">{t("x_configureHint")}</p>
          {!draft.id && <p className="notice">{t("x_autoIssue")}</p>}
          {groups.length > 0 && <label>
            {t("x_name")}
            <input
              required
              maxLength={80}
              disabled={busy}
              value={draft.name}
              onChange={(e) => set({ ...draft, name: e.target.value })}
            />
          </label>}
          <label>
            {t("x_profile")}
            <select
              disabled={busy}
              value={draft.profile}
              onChange={(e) =>
                edit({ ...draft, profile: e.target.value, inboundId: 0, protocol: undefined })
              }
            >
              {!profiles.includes(draft.profile) && <option disabled value={draft.profile}>{t("x_missingProfile")} · {draft.profile}</option>}
              {profiles.map((id) => (
                <option key={id}>{id}</option>
              ))}
            </select>
          </label>
          {!groups.length ? <p>{t("x_groups")}</p> : <>
          <fieldset className="group-picker" disabled={busy}>
            <legend>{t("x_groupsAllowed")}</legend>
            <p className="muted">{t("x_groupsHint")}</p>
            {groups.map(group => (
              <label className="check-row" key={groupKey(group)}>
                <input
                  type="checkbox"
                  checked={selected(group)}
                  onChange={event => toggleGroup(group, event.target.checked)}
                />
                <span>{groupLabel(group)}</span>
              </label>
            ))}
          </fieldset>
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
          </>}
          <button className="btn" type="button" disabled={busy || !profiles.includes(draft.profile)} onClick={probe}>
            {t("x_probe")}
          </button>
          {report && <p role="status">3X-UI {report.version} · {t("x_connected")} {report.inbounds.length}/{report.total}</p>}
          {report?.version === "3.13.0" && (
            <p role="status">{t(report.mcpEnabled === undefined ? "x_mcpUnknown" : report.mcpEnabled ? "x_mcpOn" : "x_mcpOff")}</p>
          )}
          {report && !report.inventory && report.revocationIsolation === undefined && (
            <p role="status">{t("x_revocationUnknown")}</p>
          )}
          {report && report.revocationIsolation === false && (
            <p role="status">{t("x_revocationSweep")}</p>
          )}
          {report && report.revocationIsolation === true && (
            <p role="status">{t(report.version === "3.12.0" ? "x_revocationIsolated" : "x_noRestart")}</p>
          )}
          {report?.inventory && !ports?.length && <p role="status">{t("x_none")}</p>}
          {missing && !draft.inboundId && <p role="alert">{previous.protocol ?? "VLESS"} #{previous.inboundId} {t("x_missing")}</p>}
          {ports &&
            (listeners.length ? (
              <label>
                Inbound
                <select
                  value={draft.inboundId}
                  disabled={busy}
                  onChange={(e) =>
                    set({ ...draft, inboundId: Number(e.target.value), protocol: ports.find(r=>r.id===Number(e.target.value))?.protocol })
                  }
                >
                  {!draft.inboundId && <option value={0} disabled>{t("x_choose")}</option>}
                  {listeners.map((r) => (
                                      <option key={r.id} value={r.id} disabled={!!r.reason}>
                                        {r.remark ? `${r.remark} · ` : ""}{r.protocol ?? "VLESS"}{r.native ? " Native" : ""} #{r.id} · {r.port}{r.reason ? ` — ${t(`x_reason_${r.reason}` as const)}` : ""}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p role="status">{t("x_none")}</p>
            ))}
          {native && <label className="notice" key={`${draft.profile}:${draft.inboundId}`}>
            <input type="checkbox" required name="native" disabled={busy}/>{t("x_native")}
          </label>}
          {groups.length > 0 && <button
            className="btn primary"
            disabled={busy || !draft.inboundId || !ports?.length || !selectedGroups.length || !draft.name.trim()}
          >
            {t("x_save")}
          </button>}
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