import { useEffect, useRef, useState } from "react";
import { ApiClientError, request } from "../api";
import { useUI } from "../ui";
import { useResource } from "./useResource";
import { RetirePanel } from "./RetirePanel";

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
  removalBlocked?: "enabled" | "devices" | "jobs" | "assignments" | null;
};
type Target = { id: string; revision: string | null; editable?: boolean; unavailable?: boolean; readOnly?: boolean; assigned?: boolean; removalRevision?: string };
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
  const [connectNew, setConnectNew] = useState(false);
  const { data, failure } = useResource(load, generation);
  const { error, t } = useUI();
  if (failure) return <p role="alert">{error(failure)}</p>;
  if (!data) return <p role="status">{t("loading")}</p>;
  return <Editor catalog={data} refresh={refresh} created={created}
    connectNew={connectNew} onConnectStarted={() => setConnectNew(false)} onRegistered={id => {
    select(id);
    setConnectNew(true);
    reload(n => n + 1);
  }} onRemoved={id => {
    if (id === created) select("");
    reload(n => n + 1);
  }} />;
}
function Editor({
  catalog: { panels, profiles, groups, targets = [], canRegister },
  refresh, created, connectNew, onConnectStarted, onRegistered, onRemoved,
}: {
  created: string;
  connectNew: boolean;
  onConnectStarted: () => void;
  onRegistered: (id: string) => void;
  onRemoved: (id: string) => void;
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
  const [open, setOpen] = useState(false);
  const [formOpened, setFormOpened] = useState(0);
  const [renaming, rename] = useState<number>();
  const [deleting, confirmDelete] = useState<number>();
  const [confirmName, setConfirmName] = useState("");
  const [connecting, connect] = useState<string>();
  const [busy, lock] = useState(false);
  const [message, notify] = useState("");
  const [services,setServices]=useState<string>();
  const [removal, setRemoval] = useState<{ id: string; revision: string }>();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  type Listener = { id:number; port:number; protocol?:string; native?:true; remark?:string; reason?:"remote"|"unsupported"|"member"|"subscription"|"disabled" };
  type Report = { lastTested?: string; tested?: boolean; inventory?: Listener[]; version: string; total: number; inbounds: Listener[]; revocationIsolation?: boolean; mcpEnabled?: boolean };
  const [report, list] = useState<Report>();
  const ports = report?.inbounds;
  const native = ports?.find(r=>r.id===draft.inboundId && r.protocol===draft.protocol)?.native;
  const listeners: Listener[] = report?.inventory ?? ports ?? [];
  useEffect(() => {
    if (!open) return;
    headingRef.current?.focus({ preventScroll: true });
    formRef.current?.scrollIntoView?.({ block: "start" });
  }, [open, formOpened]);
  function edit(p: Panel) {
    rename(undefined);
    set({ ...p, accessGroups: p.accessGroups ?? [{ provider: p.provider, group: p.group }] });
    list(undefined);
    notify("");
  }
  function openForm(p: Panel, trigger?: HTMLElement | null) {
    returnFocus.current = trigger ?? null;
    edit(p);
    setOpen(true);
    setFormOpened(n => n + 1);
  }
  function restoreFocus() {
    const target = returnFocus.current;
    returnFocus.current = null;
    target?.focus();
  }
  function closeForm() {
    setOpen(false);
    notify("");
    list(undefined);
    rename(undefined);
    restoreFocus();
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
      if (!Array.isArray(inbounds)) throw new Error();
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
  // A just-registered panel continues straight to its first connection; the probe only reads.
  useEffect(() => {
    if (!connectNew || !profiles.includes(created)) return;
    onConnectStarted();
    setOpen(true);
    setFormOpened(n => n + 1);
    probe();
  }, []);
  const removable = (target: Target) =>
    typeof target.removalRevision === "string" && target.removalRevision.length > 0 &&
    !target.readOnly && !target.assigned && !panels.some(panel => panel.profile === target.id);
  function removeProfile(id: string, revision: string) {
    void run(async () => {
      const result = await post("/profiles/remove", { profile: id, revision }) as { removed?: boolean };
      if (result?.removed !== true) throw new Error();
      setRemoval(undefined);
      if (connecting === id) connect(undefined);
      if (services === id) setServices(undefined);
      onRemoved(id);
    });
  }
  function save(p: Panel) {
    void run(async () => {
      await post("", p);
      setOpen(false);
      restoreFocus();
      refresh();
    });
  }
  const removalBlock = (p: Panel) => {
    if (p.removalBlocked === undefined) return undefined;
    if (p.removalBlocked === null) return p.enabled ? "enabled" : undefined;
    return p.removalBlocked;
  };
  const canRemoveConnection = (p: Panel) =>
    p.removalBlocked === null && !p.enabled && p.id !== undefined && p.revision !== undefined;
  function removeConnection(p: Panel) {
    const { id, revision } = p;
    if (id === undefined || revision === undefined) return;
    void run(async () => {
      const result = await post("/remove", { id, revision }) as { removed?: boolean };
      if (result?.removed !== true) throw new Error();
      confirmDelete(undefined);
      setConfirmName("");
      refresh();
    });
  }
  const previous = panels.find(p => p.id === draft.id && p.profile === draft.profile && p.protocol === draft.protocol);
  const missing = previous && ports && !ports.some(r => r.id === previous.inboundId && r.protocol === previous.protocol);
  const profileRows: Target[] = [
    ...targets,
    ...profiles.filter(id => !targets.some(target => target.id === id))
      .map(id => ({ id, revision: null, readOnly: true })),
  ];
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
      <div className="panel-editor-head">
        <h2>3X-UI · Strict / Native</h2>
        <p className="notice">{t("x_strict")}</p>
      </div>
      {message && (
        <p role="alert" className="error-text">
          {message}
        </p>
      )}
      <section className="panel-group" aria-labelledby="xui-connections-title">
        <div className="panel-group-head">
          <h3 id="xui-connections-title">{t("x_connections")}</h3>
          <button className="btn primary" type="button" disabled={busy || !profiles.length}
            onClick={event => openForm(fresh, event.currentTarget)}>{t("x_newConnection")}</button>
        </div>
        {panels.length ? (
          <div className="panel-list">
            {panels.map((p) => {
              const blocked = removalBlock(p);
              const canRemove = canRemoveConnection(p);
              return (
              <div className="panel-card" data-enabled={p.enabled} key={p.id}>
                <div className="panel-card-head">
                  {renaming === p.id ? (
                    <form className="toolbar panel-rename" onSubmit={e => {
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
                  ) : deleting === p.id && canRemove ? (
                    <form className="toolbar panel-rename panel-remove" onSubmit={e => {
                      e.preventDefault();
                      if (busy || confirmName !== p.name) return;
                      removeConnection(p);
                    }}>
                      <p className="notice panel-remove-warning">{t("x_removeConnectionConfirm", { name: p.name })}</p>
                      <label>{t("x_removeConnectionName", { name: p.name })}
                        <input name="confirmName" required maxLength={80} autoComplete="off" disabled={busy}
                          value={confirmName} onChange={e => setConfirmName(e.target.value)} /></label>
                      <button className="btn primary" disabled={busy || confirmName !== p.name}>{t("x_removeConnection")}</button>
                      <button type="button" className="btn" disabled={busy}
                        onClick={() => { confirmDelete(undefined); setConfirmName(""); notify(""); }}>{t("x_cancelName")}</button>
                    </form>
                  ) : <>
                    <strong>{p.name}</strong>
                    <div className="panel-actions" role="group" aria-label={t("x_connectionActions")}>
                      {profiles.length > 0 && <button className="btn" type="button" disabled={busy}
                        onClick={() => { notify(""); confirmDelete(undefined); setConfirmName(""); rename(p.id); }}>{t("x_rename")}</button>}
                      <button className="btn" type="button"
                        disabled={busy || !profiles.length || !groups.length}
                        onClick={event => openForm({ ...p, enabled: true }, event.currentTarget)}>
                        {t("x_edit")}
                      </button>
                      {p.enabled && profiles.length > 0 && (
                        <button className="btn" type="button" disabled={busy}
                          onClick={() => {
                            if (window.confirm(t("x_confirmOff")))
                              save({ ...p, enabled: false });
                          }}>
                          {t("x_off")}
                        </button>
                      )}
                      {canRemove && deleting !== p.id && (
                        <button className="btn" type="button" disabled={busy}
                          onClick={() => { notify(""); rename(undefined); setConfirmName(""); confirmDelete(p.id); }}>
                          {t("x_removeConnection")}
                        </button>
                      )}
                      {blocked && !p.enabled && p.id !== undefined && p.revision !== undefined && (
                        <RetirePanel id={p.id} revision={p.revision} name={p.name} onDone={refresh} />
                      )}
                      {blocked && <span className="muted panel-remove-reason">{t(`x_removeBlocked_${blocked}` as const)}</span>}
                    </div>
                  </>}
                </div>
                {renaming !== p.id && deleting !== p.id && (
                  <dl className="panel-facts">
                    <div><dt>{t("x_profile")}</dt><dd>{p.profile}</dd></div>
                    <div><dt>{t("x_inbound")}</dt><dd>{p.protocol ?? "VLESS"}{p.native ? " Native" : ""} #{p.inboundId}</dd></div>
                    <div><dt>{t("x_groupsLabel")}</dt><dd>{(p.accessGroups ?? [p]).map(groupLabel).join(", ")}</dd></div>
                    <div><dt>{t("x_limit")}</dt><dd>{p.limit}</dd></div>
                    <div><dt>{t("x_status")}</dt><dd><span className="panel-state" data-enabled={p.enabled}>{t(p.enabled ? "x_enabled" : "x_disabled")}</span></dd></div>
                  </dl>
                )}
              </div>
            );})}
          </div>
        ) : <p className="muted panel-empty">{t("x_noConnections")}</p>}
      </section>
      {open && profiles.length > 0 && (
        <form
          ref={formRef}
          className="query panel-connection-form"
          aria-labelledby="xui-connection-form-title"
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
          <div className="panel-form-head">
            <h3 id="xui-connection-form-title" ref={headingRef} tabIndex={-1}>
              {draft.id ? t("x_editConnection", { name: draft.name }) : t("x_newConnection")}
            </h3>
            <button type="button" className="btn" disabled={busy} onClick={closeForm}>{t("x_cancelName")}</button>
          </div>
          <fieldset className="panel-form-section">
            <legend>{t("x_sectionConnection")}</legend>
            <p className="muted">{t("x_configureHint")}</p>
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
            <div className="panel-form-actions">
              <button className="btn" type="button" disabled={busy || !profiles.includes(draft.profile)} onClick={probe}>
                {t("x_probe")}
              </button>
            </div>
            {report && <p role="status">{report.lastTested ? "LucX" : "3X-UI"} {report.version} · {t("x_connected")} {report.inbounds.length}/{report.total}</p>}
            {report?.lastTested && <p>
              {t("x_lastTested", { version: report.lastTested })}
              {report.tested === false && <> {t("x_untested")}</>}
            </p>}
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
                  {t("x_inbound")}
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
            {native && <label className="notice check-row" key={`${draft.profile}:${draft.inboundId}`}>
              <input type="checkbox" required name="native" disabled={busy}/><span>{t("x_native")}</span>
            </label>}
          </fieldset>
          <fieldset className="panel-form-section">
            <legend>{t("x_sectionAccess")}</legend>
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
          </fieldset>
          <div className="panel-form-foot">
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
          </div>
        </form>
      )}
      <section className="panel-group" aria-labelledby="xui-profiles-title">
        <div className="panel-group-head">
          <h3 id="xui-profiles-title">{t("x_serverProfiles")}</h3>
          {canRegister && !adding && <button className="btn" type="button" disabled={busy}
            onClick={() => { notify(""); connect(undefined); add(true); }}>{t("x_addPanel")}</button>}
        </div>
        {canRegister && adding && (
          <form className="query panel-add-form" autoComplete="off" onSubmit={event => {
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
            <label>{t("x_linksBase")}<input name="subBase" type="url" disabled={busy}
                          maxLength={1800} placeholder="https://vpn.example.org/sub/" spellCheck={false} /></label>
            <label className="check-row"><input type="checkbox" name="autoMember" disabled={busy}/><span>{t("x_autoMember")}</span></label>
            <label>{t("x_memberBase")}<input name="memberBase" type="url" disabled={busy}
              maxLength={512} placeholder="https://vpn.example.org/" spellCheck={false} /></label>
            <label>{t("x_memberKey")}<input name="memberKey" type="password" disabled={busy}
              maxLength={256} autoComplete="new-password" /></label>
            <label>{t("x_token")}<input name="token" type="password" required disabled={busy}
              maxLength={256} autoComplete="new-password" /></label>
            <div className="panel-form-foot">
              <button type="submit" className="btn primary" disabled={busy}>{t("x_verifySave")}</button>
              <button type="button" className="btn" disabled={busy} onClick={() => add(false)}>{t("x_cancelName")}</button>
            </div>
          </form>
        )}
        {!profiles.length ? (
          <p>{t(canRegister ? "x_addHint" : targets.length ? "x_pending" : "x_setup")}</p>
        ) : null}
        {profileRows.length > 0 && (
          <div className="panel-list target-list">
            {profileRows.map((row) => {
              const { id, revision, unavailable, editable, readOnly, removalRevision } = row;
              const canRemove = removable(row);
              return (
              <div className="panel-target" data-editable={editable ? "true" : "false"} key={id}>
                <div className="panel-target-head">
                  <strong>{id}</strong>
                  {!editable && !unavailable && <span className="panel-badge">{t("x_staticProfile")}</span>}
                  <div className="panel-actions" role="group" aria-label={t("x_profileActions")}>
                    {editable && revision && !unavailable && <button type="button" className="btn" disabled={busy}
                      onClick={()=>{connect(undefined);setServices(services===id ? undefined:id);}}>{t("x_services")}</button>}
                    {unavailable ? <span role="alert">{t("x_tokenUnavailable")}</span> :
                      readOnly ? null : connecting !== id ? (
                      <button type="button" className="btn" disabled={busy} onClick={() => { notify(""); connect(id); }}>
                        {t(revision ? "x_rotateToken" : "x_connect")}
                      </button>
                    ) : null}
                    {canRemove && removal?.id !== id && <button type="button" className="btn" disabled={busy}
                      onClick={() => { notify(""); setRemoval({ id, revision: removalRevision! }); }}>
                      {t("x_removeProfile")}
                    </button>}
                  </div>
                </div>
                {removal?.id === id && canRemove && (
                  <div className="panel-inline-form" role="alertdialog" aria-label={t("x_removeProfile")}>
                    <p>{t("x_removeProfileConfirm", { id })}</p>
                    <div className="panel-form-foot">
                      <button type="button" className="btn primary" disabled={busy}
                        onClick={() => removeProfile(id, removal.revision)}>{t("x_removeConfirm")}</button>
                      <button type="button" className="btn" disabled={busy}
                        onClick={() => setRemoval(undefined)}>{t("x_cancelName")}</button>
                    </div>
                  </div>
                )}
                {editable && services===id && revision && !unavailable && <form className="query panel-inline-form" autoComplete="off" onSubmit={event=>{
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
                  <p className="muted">{t("x_memberCheckHint")}</p>
                  <label className="check-row"><input type="checkbox" name="autoMember" disabled={busy}/><span>{t("x_autoMember")}</span></label>
                  <label>{t("x_memberBase")}<input type="url" name="memberBase" disabled={busy} maxLength={512}/></label>
                  <label>{t("x_memberKey")}<input type="password" name="memberKey" autoComplete="new-password" disabled={busy} maxLength={256}/></label>
                  <label>{t("x_memberCheckBase")}<input type="url" name="memberCheckBase" disabled={busy} maxLength={512} spellCheck={false}/></label>
                  <label>{t("x_memberCheckKey")}<input type="password" name="memberCheckKey" autoComplete="new-password" disabled={busy} maxLength={256}/></label>
                  <label>{t("x_vlessBase")}<input type="url" name="vlessBase" disabled={busy} maxLength={512}/></label>
                  <div className="panel-form-foot">
                    <button className="btn primary" disabled={busy}>{t("x_verifySave")}</button>
                  </div>
                </form>}
                {connecting===id && !unavailable && (
                  <form className="toolbar panel-inline-form" onSubmit={event => {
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
            );})}
          </div>
        )}
      </section>
    </section>
  );
}
