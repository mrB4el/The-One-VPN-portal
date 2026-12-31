import React, { useCallback, useState } from "react";
import {
  getAdminUsers,
  request,
  type SyncJobRow,
  getAdminJobs,
  getAdminPanels,
  getAdminAudit,
  getAdminUser,
  blockUser,
  changeHold,
  changeAdminRights,
  unblockUser,
  resyncUser,
  type ActionResponse,
  type AdminUserRow,
  ApiClientError,
} from "../api";
import { Monitor } from "../features/PanelMonitor";
import { getAdminSummary } from "../api";
import { useResource } from "../features/useResource";
import { useUI } from "../ui";
import { SecurityEditor } from "../features/SecurityEditor";
import { IdpEditor } from "../features/IdpEditor";
import { AssignPanel } from "../features/AssignPanel";
import { DeviceCheck } from "../features/DeviceCheck";
import { BrandEditor } from "../features/BrandEditor";
import {
  LayoutDashboard,
  ShieldCheck,
  KeyRound,
  Palette,
  Server,
  ScrollText,
  ListChecks,
  UsersRound,
  UserLock,
  Clock3,
  CircleAlert,
} from "lucide-react";
const metrics = {
  total: UsersRound,
  blocked: UserLock,
  pending: Clock3,
  failed: CircleAlert,
};
function Summary({ revision, open, busy }: { revision: number; open:(filter:string)=>void; busy:boolean }) {
  const { t, error } = useUI();
  const { data, failure } = useResource(getAdminSummary, revision);
  if (failure) return <p role="alert">{error(failure)}</p>;
  if (!data) return <p role="status">{t("loading")}</p>;
  return (
    <>
    <dl className="metrics">
      {(Object.keys(metrics) as (keyof typeof metrics)[]).map((key) => {
        const Icon = metrics[key];
        return (
          <div key={key} className="card">
            <dt>
              <Icon size={18} aria-hidden />
              {t("adm_" + key)}
            </dt>
            <dd>{data[key]}</dd>
          </div>
        );
      })}
    </dl>
    {typeof data.overdue === "number" && <div className="queue-pulse" role="group" aria-label={t("adm_queueGlobal")}>
      <strong>{t("adm_queueGlobal")}</strong>
      {([ ["PENDING",data.pending], ["RUNNING",data.running], ["overdue",data.overdue], ["issues",data.issues] ] as const)
        .map(([filter,count]) => <button key={filter} className="btn" data-queue={filter} disabled={busy}
          onClick={()=>open(filter)}>{t("adm_"+filter)} <b>{count}</b></button>)}
    </div>}
    </>
  );
}

const recentJobs = () => getAdminJobs(undefined, 3);
const recentEvents = () => getAdminAudit(5);
type Destination = "panels" | "jobs" | "audit";


function Overview({ revision, go, manage, openPanel }: {
  manage: boolean; revision: number; go: (tab: Destination) => void; openPanel:(id:number)=>void;
}) {
  const { t, date } = useUI();
  const panels = useResource(getAdminPanels, revision);
  const jobs = useResource(recentJobs, revision);
  const audit = useResource(recentEvents, revision);
  const [selected, select] = useState<number>();
  const servers = panels.data?.panels;
  const heading = (tab: Destination, title: string) => (
    <div className="overview-head">
      <h3>{t(title)}</h3>
      <button className="btn" onClick={() => go(tab)}>{t("adm_open_" + tab)}</button>
    </div>
  );
  return (
    <div className="overview">
      <section className="card">
        {heading("panels", "adm_panels")}
        {!servers ? <State failure={panels.failure} /> : !servers.length ? <p>{t("adm_empty")}</p> : <>
          <p>{t("adm_assignments")}: <strong>{servers.reduce((n, p) => n + p.assignments, 0)}</strong>
            {" · "}{t("adm_enabledCount")}: <strong>{servers.filter(p => p.enabled).length} / {servers.length}</strong></p>
          <small>{t("adm_snapshot")}</small>
          <ul>{servers.map(p => (
            <li key={p.id}>
              <div>
                <strong>{p.name}</strong>
                <small>{t("adm_assignments")}: {p.assignments} · {t("adm_panelQueued")}: {p.queued}</small>
                {!!p.unverified && <small className="error-text">{t("adm_panelUnverified")}: {p.unverified}</small>}
                {!!p.issues && <button className="btn" data-panel-issues={p.id} onClick={()=>openPanel(p.id)}>
                  {t("adm_issues")}: {p.issues}
                </button>}
                {manage && p.enabled && p.capabilities?.monitoring && <>
                  <button className="btn" aria-expanded={selected === p.id}
                    onClick={() => select(selected === p.id ? undefined : p.id)}>
                    {t(selected === p.id ? "adm_stopMonitor" : "adm_monitor")}
                  </button>
                  {selected === p.id && <Monitor id={p.id} />}
                </>}
              </div>
              <span className={p.enabled ? "on" : "off"}>{t(p.enabled ? "adm_panelEnabled" : "adm_off")}</span>
            </li>
          ))}</ul>
        </>}
      </section>
      <section className="card">
        {heading("jobs", "adm_recent")}
        {!jobs.data?.jobs ? <State failure={jobs.failure} /> : !jobs.data.jobs.length ? <p>{t("adm_empty")}</p> :
          <ul>{jobs.data.jobs.map(j => (
            <li key={j.id}>
              <div><strong>#{j.id} · {j.action}</strong><small>{date(j.createdAt)}</small></div>
              <span className={j.status === "FAILED" ? "issue" : ""}>{t("adm_" + j.status)}</span>
            </li>
          ))}</ul>}
      </section>
      <section className="card">
        {heading("audit", "adm_events")}
        {!audit.data?.events ? <State failure={audit.failure} /> : !audit.data.events.length ? <p>{t("adm_empty")}</p> :
          <ul>{audit.data.events.map(e => (
            <li key={e.id}>
              <div><strong>{e.action}</strong><small>{date(e.createdAt)}</small></div>
              <span className={e.success ? "on" : "issue"}>{t(e.success ? "adm_success" : "adm_error")}</span>
            </li>
          ))}</ul>}
      </section>
    </div>
  );
}

const jobStates = [
  "PENDING",
  "RUNNING",
  "DONE",
  "FAILED",
  "UNSUPPORTED",
  "SUPERSEDED",
];
const icons = {
  overview: LayoutDashboard,
  users: UsersRound,
  panels: Server,
  jobs: ListChecks,
  audit: ScrollText,
  brand: Palette,
  security: ShieldCheck,
  idp: KeyRound,
};
const tabs = ["overview", "users", "panels", "jobs", "audit", "idp", "security", "brand"] as const;
import { PanelEditors, PanelWarnings, panelJobError } from "../providers/panels";
export function AdminPage({
  manage,
}: {
  manage?: boolean;
  onSignOut: () => Promise<void>;
}) {
  const { t } = useUI();
  const [tab, go] = useState<(typeof tabs)[number]>(manage ? "overview" : "users");
  const [queue, selectQueue] = useState({filter:"",backend:"",key:0});
  function openQueue(filter="",backend="") {
    selectQueue(previous=>({filter,backend,key:previous.key+1}));
    go("jobs");
  }
  const [revision, refresh] = React.useReducer((n) => n + 1, 0);
  const [busy, lock] = useState(false);
  return (
    <main className="page">
      <header className="page-header">
        <h1>{t("adminArea")}</h1>
        <button className="btn" disabled={busy} onClick={refresh}>
          {t("refresh")}
        </button>
      </header>
      <div className="workspace">
        <nav className="rail" aria-label={t("adminArea")}>
          <p className="eyebrow">{t("c_workspace")}</p>
          {tabs
            .filter((key) => manage || (key !== "brand" && key !== "idp" && key !== "security"))
            .map((key) => (
              <button
                key={key}
                className={tab === key ? "btn active" : "btn"}
                aria-current={tab === key ? "page" : undefined}
                aria-pressed={tab === key}
                disabled={busy}
                onClick={() => key === "jobs" ? openQueue() : go(key)}
              >
                {React.createElement(icons[key], {
                  size: 18,
                  "aria-hidden": true,
                })}
                {t(key === "brand" ? "c_brand" : "adm_" + key)}
              </button>
            ))}
        </nav>
        <div className="workbody">
          <Summary revision={revision} open={openQueue} busy={busy} />
          <h2>{t(tab === "brand" ? "c_brand" : "adm_" + tab)}</h2>
          {tab === "overview" ? (
            <Overview manage={manage === true} revision={revision} openPanel={id=>openQueue("issues",String(id))}
              go={destination=>destination === "jobs" ? openQueue() : go(destination)} />
          ) : tab === "security" && manage ? (
            <SecurityEditor key={revision} {...{busy, lock}} />
          ) : tab === "idp" && manage ? (
            <IdpEditor key={revision} {...{busy, lock}} />
          ) : tab === "brand" && manage ? (
            <BrandEditor />
          ) : tab === "users" ? (
            <UsersTab {...{ revision, refresh, busy, lock, manage }} />
          ) : tab === "panels" ? (
            <>
              <Panels revision={revision} />
              {manage && <PanelEditors key={revision} refresh={refresh} />}
            </>
          ) : tab === "jobs" ? (
            <Jobs key={queue.key} initial={queue} {...{revision, manage, busy, lock, refresh}} />
          ) : (
            <Audit revision={revision} />
          )}
        </div>
      </div>
    </main>
  );
}
function Table({
  columns,
  rows,
}: {
  columns: string[];
  rows: React.ReactNode[][];
}) {
  const { t } = useUI();
  if (!rows.length) return <p className="muted">{t("adm_empty")}</p>;
  const labels = columns.map((c) => (c === "#" ? c : t("adm_" + c)));
  return (
    <div className="grid-wrap">
      <table>
        <thead>
          <tr>
            {labels.map((c) => (
              <th key={c} scope="col">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((v, j) => (
                <td key={j} data-label={labels[j]}>
                  {v ?? "—"}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function State({ failure }: { failure: unknown }) {
  const { t, error } = useUI();
  return failure ? (
    <p role="alert">{error(failure)}</p>
  ) : (
    <p role="status">{t("loading")}</p>
  );
}
const actions = { block: blockUser, unblock: unblockUser, sync: resyncUser };
type Action = keyof typeof actions;
type DetailAction = Action | "grant" | "revoke";
const size = 20;
const statuses = [
  "PROVISIONING",
  "ACTIVE",
  "DISABLED",
  "BLOCKED",
  "FAILED",
  "REVOKE_PENDING",
];
function UsersTab({
  manage,
  revision,
  refresh,
  busy,
  lock,
}: {
  manage?: boolean;
  busy: boolean;
  lock: (v: boolean) => void;
  revision: number;
  refresh: () => void;
}): React.JSX.Element {
  const { t } = useUI();
  const [filters, setFilters] = useState<Record<string, string>>({
    sort: "createdAt",
    dir: "desc",
  });
  const [offset, page] = useState(0);
  const loadPage = useCallback(
    () => getAdminUsers(size, offset, filters),
    [offset, filters],
  );
  const { data, failure } = useResource(loadPage, revision);
  const visible = data?.users ?? [];
  const total = data?.total ?? 0;

  // A mutation or another operator can remove the last matching row.
  React.useEffect(() => {
    if (data && offset > 0 && offset >= data.total && !data.users.length) {
      page(Math.max(0, Math.ceil(data.total / size) - 1) * size);
    }
  }, [data, offset]);

  const [id, select] = useState<number>();
  const [result, report] = useState<{
    action: DetailAction | "requested";
    response: ActionResponse;
  }>();
  function changePage(next: number) {
    page(next);
    select(undefined);
    report(undefined);
  }
  return (
    <section className="card admin-panel">
      {result && (
        <p className="notice" role="status">
          {result.action === "grant" || result.action === "revoke" ? (
            <strong>#{result.response.userId} · {t("adm_" + result.action + "Done")}</strong>
          ) : <><strong>
            #{result.response.userId} · {t("adm_" + result.action)}
          </strong>{" "}
          {result.response.status && t("status_" + result.response.status)} ·{" "}
          {t("adm_added")}: {result.response.jobsEnqueued ?? "—"}.{" "}
          {result.response.replayed && t("adm_repeat")}{" "}
          {result.response.note &&
            result.response.jobsEnqueued === 0 &&
            t(result.action === "sync" ? "adm_noEnabled" : "adm_none")}{" "}
          {result.action === "unblock" && t("adm_reauth")} {t("adm_warning")}</>}
        </p>
      )}
      {id !== undefined && (
        <Detail
          key={`${id}:${revision}`}
          {...{ id, revision, busy, lock, manage }}
          close={() => select(undefined)}
          done={(action, response) => {
            select(undefined);
            report({ action, response });
            refresh();
          }}
        />
      )}
      <fieldset disabled={busy}>
        <form
          className="query"
          onSubmit={(e) => {
            e.preventDefault();
            const next: Record<string, string> = {};
            new FormData(e.currentTarget).forEach((value, key) => {
              if (String(value).trim()) next[key] = String(value).trim();
            });
            setFilters(next);
            changePage(0);
          }}
        >
          <input
            type="search"
            name="q"
            maxLength={120}
            aria-label={t("adm_search")}
            placeholder={t("adm_search")}
          />
          <select name="status" aria-label={t("adm_status")}>
            <option value="">{t("adm_all")}</option>
            {statuses.map((s) => (
              <option key={s} value={s}>
                {t("status_" + s)}
              </option>
            ))}
          </select>
          <select name="sort" aria-label={t("adm_sort")}>
            {["createdAt", "displayName", "lastSeenAt", "status"].map((s) => (
              <option key={s} value={s}>
                {t("adm_" + s)}
              </option>
            ))}
          </select>
          <select name="dir" aria-label={t("adm_dir")}>
            {["desc", "asc"].map((s) => (
              <option key={s} value={s}>
                {t("adm_" + s)}
              </option>
            ))}
          </select>
          <button className="btn primary" disabled={busy}>
            {t("adm_apply")}
          </button>
        </form>

        {!data ? (
          <State failure={failure} />
        ) : (
          <UserRows rows={visible} detail={id} lock={lock} refresh={refresh}
            open={(userId) => { report(undefined); select(userId); }} />
        )}
        <div className="toolbar pager">
          <button
            className="btn"
            disabled={!offset || busy}
            onClick={() => {
              changePage(offset - size);
            }}
          >
            {t("adm_prev")}
          </button>
          {data && (
            <span aria-live="polite">
              {visible.length
                ? `${offset + 1}–${offset + visible.length}`
                : "0"}{" "}
              {t("adm_of")} {total}
            </span>
          )}
          <button
            className="btn"
            disabled={
              !data || offset + size >= total || offset >= 1000000 || busy
            }
            onClick={() => {
              changePage(offset + size);
            }}
          >
            {t("adm_next")}
          </button>
        </div>
      </fieldset>
    </section>
  );
}
type Outcome = { label: string; retry?: boolean };

// The table unmounts on a new query, page or revision. Never carry selections across lists.
function UserRows({ rows, detail, open, lock, refresh }: {
  rows: AdminUserRow[];
  detail?: number;
  open: (id: number) => void;
  lock: (busy: boolean) => void;
  refresh: () => void;
}) {
  const { t, date, error } = useUI();
  const [picked, setPicked] = useState<number[]>([]);
  const [action, choose] = useState<Action>();
  const [results, setResults] = useState<Record<number, Outcome>>();
  const review = !!action && !results;
  const titles = { sync: "c_bulk", block: "c_block", unblock: "c_unblock" };
  const selected = rows.filter(row => picked.includes(row.id));
  const canHold = selected.every(row => row.role === "USER" && row.updatedAt && row.adminBlocked === selected[0]?.adminBlocked);
  const hold = selected[0]?.adminBlocked ? "unblock" : "block";
  const running = React.useRef(false);
  const mounted = React.useRef(true);
  React.useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  function toggle(id: number) {
    setPicked(ids => ids.includes(id) ? ids.filter(n => n !== id) : [...ids, id]);
  }

  async function submit() {
    if (running.current || !action) return;
    running.current = true;
    lock(true);
    setResults(results ?? {});
    const next = { ...results };
    try {
      for (const row of selected) {
        const { id } = row;
        if (!mounted.current) break;
        if (results && !results[id]?.retry) continue;
        try {
          if (action !== "sync") {
            const response = await changeHold(row, action);
            next[id] = { label: `${t("status_" + response.status)} · ${t("adm_added")}: ${response.jobsEnqueued}` };
            setResults({ ...next });
            continue;
          }
          const response = await resyncUser(id);
          const label = response.replayed ? t("c_received") : response.jobsEnqueued === 0
            ? t("adm_noEnabled") : `${t("adm_added")}: ${response.jobsEnqueued}`;
          next[id] = { label };
        } catch (e) {
          const api = e instanceof ApiClientError ? e : undefined;
          const denied = api?.httpStatus === 401 || api?.httpStatus === 403;
          next[id] = { label: action === "sync" ? error(e) : `${error(e)} ${t("c_verifyHold")}`, retry: action === "sync" && !denied && (!api || api.retryable || api.httpStatus >= 500 || api.httpStatus === 429) };
          if (denied || api?.httpStatus === 429) break;
        }
        setResults({ ...next });
      }
    } finally {
      setResults(next);
      running.current = false;
      lock(false);
    }
  }

  return <>
    {selected.length > 0 && <div className="notice" role={review ? "alertdialog" : "region"} aria-label={t(action ? titles[action] : "c_selected")}>
      <strong>{t("c_selected")}: {selected.length}</strong>
      {(review || results) && <>
        <h3>{t(titles[action!])}</h3>
        <p>{t(action === "sync" ? "c_scope" : action === "block" ? "c_localHold" : "adm_reauth")} {t("adm_warning")}</p>
        <ul aria-live="polite">{selected.map(row => <li key={row.id}>
          #{row.id} · {row.displayName}
          {results && ` — ${results[row.id]?.label ?? (running.current ? t("loading") : t("c_skipped"))}`}
        </li>)}</ul>
      </>}
      <div className="toolbar">
        {results ? <>
          {Object.values(results).some(item => item.retry) &&
            <button className="btn" onClick={submit}>{t("c_retryBulk")}</button>}
          <button className="btn" onClick={refresh}>{t("c_dismiss")}</button>
        </> : <>
          {review ? <button className="btn primary" onClick={submit}>{t("adm_confirm")}</button> : <>
            <button className="btn primary" onClick={() => choose("sync")}>{t("c_bulk")}</button>
            {canHold && <button className="btn" onClick={() => choose(hold)}>{t(titles[hold])}</button>}
          </>}
          <button className="btn" onClick={() => { choose(undefined); setPicked([]); }}>{t("cancel")}</button>
        </>}
      </div>
    </div>}
          <Table
            columns={[
              "pick",
              "#",
              "displayName",
              "role",
              "status",
              "policy",
              "blocked",
              "groups",
              "lastSeenAt",
              "details",
            ]}
            rows={rows.map((r) => [
              <input type="checkbox" aria-label={`${t("adm_pick")} #${r.id} ${r.displayName}`}
                disabled={review || !!results || detail !== undefined}
                checked={picked.includes(r.id)} onChange={() => toggle(r.id)} />,
              r.id,
              <>
                <strong>{r.displayName}</strong>
                <small>{r.email}</small>
              </>,
              r.role,
              t("status_" + r.status),
              t(r.enabledByPolicy ? "adm_yes" : "adm_no"),
              t(r.adminBlocked ? "adm_yes" : "adm_no"),
              r.groups.join(", ") || "—",
              date(r.lastSeenAt),
              <button
                className="btn"
                aria-expanded={detail === r.id}
                disabled={picked.length > 0}
                onClick={() => open(r.id)}
              >
                {t("adm_details")}
              </button>,
            ])}
          />
  </>;
}

function Detail({
  manage,
  id,
  revision,
  busy,
  lock,
  close,
  done,
}: {
  manage?: boolean;
  id: number;
  revision: number;
  busy: boolean;
  lock: (v: boolean) => void;
  close: () => void;
  done: (action: DetailAction | "requested", response: ActionResponse) => void;
}) {
  const { t, date, error } = useUI();
  const load = useCallback(() => getAdminUser(id), [id]);
  const { data: u, failure } = useResource(load, revision);
  const [assigning, setAssigning] = useState(false);
  const [pending, ask] = useState<DetailAction>();
  const [problem, setProblem] = useState<unknown>();
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    ref.current?.focus();
  }, []);
  async function confirm(action: DetailAction) {
    if (busy || !u || u.id !== id) return;
    lock(true);
    setProblem(undefined);
    try {
      if (action === "grant" || action === "revoke") {
        if (!manage || !u.canChangeAdmin) return;
        done(action, await changeAdminRights(u, action === "grant"));
        return;
      }
      const response = await actions[action](id);
      if (response.userId !== id) throw new Error();
      done(action, response);
    } catch (e) {
      setProblem(e);
    } finally {
      lock(false);
    }
  }
  return (
    <div className="notice detail" tabIndex={-1} ref={ref}>
      <div className="toolbar">
        <strong>
          #{id} · {u?.displayName}
        </strong>
        <button className="btn" disabled={busy} onClick={close}>
          {t("adm_close")}
        </button>
      </div>
      {!u ? (
        <State failure={failure} />
      ) : u.id !== id ? (
        <p role="alert">{t("INTERNAL")}</p>
      ) : (
        <>
          <p>
            {u.email} · {t("status_" + u.status)} · {u.groups.join(", ")}{" "}
            {u.disabledReason}
          </p>
          <p className="muted">
            IdP: {u.issuer} · Subject: {u.subject}
          </p>
          <p>{t("adm_role")}: <strong>{u.role}</strong> {u.manualAdmin && t("adm_manual", {role:u.baseRole})}</p>
          {assigning && manage ? (
            <AssignPanel id={id} name={u.displayName} busy={busy} lock={lock}
              cancel={() => setAssigning(false)} done={response => done("requested", response)} />
          ) : pending ? (
            <div role="alertdialog" aria-label={t("adm_" + pending)}>
              <strong>
                {t("adm_" + pending)} · {u.displayName} (#{id})
              </strong>
              <p>
                {pending === "grant" || pending === "revoke"
                  ? t("adm_" + pending + "Hint", {role:u.baseRole})
                  : <>{t("adm_warning")} {pending === "unblock" && t("adm_reauth")}</>}
              </p>
              {problem != null && <p role="alert">{error(problem)}</p>}
              <div className="toolbar">
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => {
                    ask(undefined);
                    setProblem(undefined);
                  }}
                >
                  {t("cancel")}
                </button>
                <button
                  className="btn primary"
                  disabled={busy}
                  onClick={() => void confirm(pending)}
                >
                  {t("adm_confirm")}
                </button>
              </div>
            </div>
          ) : (
            <div className="toolbar">
              <button
                className="btn"
                onClick={() => ask(u.adminBlocked ? "unblock" : "block")}
              >
                {t(u.adminBlocked ? "adm_unblock" : "adm_block")}
              </button>
              <button className="btn" onClick={() => ask("sync")}>
                {t("adm_sync")}
              </button>
              {manage && u.canChangeAdmin && (
                <button className="btn" disabled={busy} onClick={() => ask(u.manualAdmin ? "revoke" : "grant")}>
                  {t(u.manualAdmin ? "adm_revoke" : "adm_grant")}
                </button>
              )}
              {manage && u.role === "USER" && (
                <button className="btn" onClick={() => setAssigning(true)}>{t("c_assignPanel")}</button>
              )}
            </div>
          )}
          <h3>{t("adm_assign")}</h3>
          <Table
            columns={[
              "server",
              "resource",
              "desired",
              "confirmed",
              "synced",
              "error",
            ]}
            rows={u.backendUsers.map((b) => [
              b.backendId,
              b.externalResourceId,
              b.desiredStatus,
              b.confirmedStatus,
              date(b.lastSyncedAt),
              b.lastError ? t(panelJobError(b.lastError)) : "—",
            ])}
          />
          <h3>{t("adm_devices")}</h3>
          <Table
            columns={[
              "server",
              "protocol",
              "policy",
              "title",
              "desired",
              "confirmed",
              ...(manage ? ["check"] : []),
            ]}
            rows={u.devices.map((d) => [
              d.backendId,
              d.protocol,
              d.policy,
              d.title,
              d.desiredStatus,
              d.confirmedStatus,
              ...(manage ? [d.issued ? <DeviceCheck key={d.id} deviceId={d.id} backendId={d.backendId} /> : "—"] : []),
            ])}
          />
          <h3>{t("adm_recent")}</h3>
          <Table
            columns={[
              "#",
              "action",
              "status",
              "attempts",
              "createdAt",
              "error",
            ]}
            rows={u.recentJobs.map((j) => [
              j.id,
              j.action,
              t("adm_" + j.status),
              j.attempts,
              date(j.createdAt),
              j.lastError ? t(panelJobError(j.lastError)) : "—",
            ])}
          />
        </>
      )}
    </div>
  );
}
function Panels({ revision }: { revision: number }) {
  const { t, error } = useUI();
  const { data, failure } = useResource(getAdminPanels, revision);
  if (failure) return <p role="alert">{error(failure)}</p>;
  if (!data) return <p role="status">{t("loading")}</p>;
  return (
    <section className="card">
      <PanelWarnings inventory={data.panels} />
      <Table
        columns={[
          "#",
          "server",
          "panelKind",
          "panelEnabled",
          "assign",
          "panelQueued",
          "panelIssues",
          "panelUnverified",
        ]}
        rows={data.panels.map((p) => [
          p.id,
          p.name,
          p.kind,
          t(p.enabled ? "adm_yes" : "adm_no"),
          p.assignments,
          p.queued,
          p.issues,
          p.unverified ?? 0,
        ])}
      />
    </section>
  );
}

function Jobs({ revision, manage, busy, lock, refresh, initial }: {
  initial: {filter:string; backend:string};
  revision: number; manage?: boolean; busy: boolean;
  lock: (busy: boolean) => void; refresh: () => void;
}) {
  const { t, date, error } = useUI();
  const [pending, review] = useState<SyncJobRow>();
  const [created, report] = useState<number>();
  const [bulk, setBulk] = useState<{ id: number; attempts: number; backendId: number }[]>();
  const [bulkResult, reportBulk] = useState<{ queued: number; skipped: number; failed?: number; skippedIds?: number[]; failedIds?: number[] }>();
  const [failureText, fail] = useState<string>();
  React.useEffect(() => { review(undefined); setBulk(undefined); }, [revision]);
  const isRetryable = (j: SyncJobRow) =>
    (j.status === "FAILED" || j.status === "UNSUPPORTED") && j.retryCandidate && (j.action === "resync" || j.action === "suspend");
  const [status, set] = useState(initial.filter);
  const [backendId, backend] = useState(initial.backend);
  const [userId, user] = useState("");
  const [pages, paginate] = useState<number[]>([]);
  const before = pages.at(-1);
  function navigate(stack:number[] = []) {
    review(undefined); setBulk(undefined); reportBulk(undefined); report(undefined); fail(undefined);
    paginate(stack);
  }
  const load = useCallback(() => getAdminJobs(status || undefined, 50, {before, backendId, userId}),
    [status, before, backendId, userId]);
  const { data, failure } = useResource(load, revision);
  const eligible = (data?.jobs ?? []).filter(isRetryable);
  async function retry() {
    if (!pending || !manage || busy) return;
    lock(true);
    fail(undefined);
    reportBulk(undefined);
    try {
      const result = await request(`/api/admin/jobs/${pending.id}/retry`, {
        method: "POST", body: JSON.stringify({attempts:pending.attempts}),
      }, true) as {sourceId:number; jobId:number};
      if (result?.sourceId !== pending.id || !Number.isSafeInteger(result.jobId) || result.jobId <= 0) throw new Error();
      report(result.jobId);
    } catch (e) {
      fail(error(e));
    } finally {
      review(undefined);
      lock(false);
      refresh();
    }
  }
  function askBulk() {
    if (!manage || busy || pending) return;
    const jobs = eligible.map(j => ({ id: j.id, attempts: j.attempts, backendId: j.backendId }));
    if (!jobs.length || jobs.length > 200) return;
    report(undefined);
    reportBulk(undefined);
    fail(undefined);
    review(undefined);
    setBulk(jobs);
  }
  async function retryBulk() {
    if (!bulk || !manage || busy) return;
    lock(true);
    fail(undefined);
    report(undefined);
    reportBulk(undefined);
    const snapshot = bulk;
    try {
      const current = eligible;
      if (snapshot.some(item => !current.some(j =>
        j.id === item.id && j.attempts === item.attempts && j.backendId === item.backendId))) {
        fail(t("adm_retryFailedChanged"));
        setBulk(undefined);
        return;
      }
      const result = await request("/api/admin/jobs/retry-failed", {
        method: "POST",
        body: JSON.stringify({ jobs: snapshot.map(({ id, attempts }) => ({ id, attempts })) }),
      }, true) as NonNullable<typeof bulkResult>;
      if (!result || !Number.isSafeInteger(result.queued) || result.queued < 0 ||
          !Number.isSafeInteger(result.skipped) || result.skipped < 0) throw new Error();
      reportBulk(result);
    } catch (e) {
      fail(error(e));
    } finally {
      setBulk(undefined);
      lock(false);
      refresh();
    }
  }
  return (
    <section className="card admin-panel">
      <div className="toolbar">
        <select
          aria-label={t("adm_status")}
          value={status}
          disabled={busy}
          onChange={(e) => { navigate(); set(e.target.value); }}
        >
          <option value="">{t("adm_all")}</option>
          <option value="overdue">{t("adm_overdue")}</option>
          <option value="issues">{t("adm_issues")}</option>
          {jobStates.map((s) => (
            <option key={s} value={s}>
              {t("adm_" + s)}
            </option>
          ))}
        </select>
        <label>{t("adm_server")} ID <input name="backendId" inputMode="numeric" disabled={busy} value={backendId}
          onChange={e=>{navigate(); backend(e.target.value);}} /></label>
        <label>{t("adm_user")} ID <input name="userId" inputMode="numeric" disabled={busy} value={userId}
          onChange={e=>{navigate(); user(e.target.value);}} /></label>
        <button className="btn" disabled={busy} onClick={()=>{navigate(); set(""); backend(""); user("");}}>{t("adm_clearQueue")}</button>
        {manage && (
          <button className="btn" disabled={busy || !eligible.length || !!pending || !!bulk} onClick={askBulk}>
            {t("adm_retryFailed")}
          </button>
        )}
        <span className="muted">{t("adm_queue")}</span>
      </div>
      <div className="toolbar">
        <button className="btn" disabled={busy || !pages.length} onClick={()=>navigate(pages.slice(0,-1))}>{t("adm_prev")}</button>
        <span role="status">{t("adm_queuePage", {page:pages.length+1})}</span>
        <button className="btn" disabled={busy || !data?.nextBefore} onClick={()=>{
          if (data?.nextBefore) navigate([...pages,data.nextBefore]);
        }}>{t("adm_next")}</button>
        {status === "overdue" && <small>{t("adm_overdueHint")}</small>}
      </div>
      <p className="muted">{t("c_retryPolicy")}</p>
      {created && <p role="status">{t("c_queued")} #{created}</p>}
      {bulkResult && (
        <p role="status">
          {t("adm_retryFailedResult", { queued: bulkResult.queued, skipped: bulkResult.skipped })}
          {!!bulkResult.skippedIds?.length && ` (${bulkResult.skippedIds.map(id=>`#${id}`).join(", ")})`}
          {!!bulkResult.failed && ` ${t("adm_retryFailedError", { count: bulkResult.failed,
            ids: (bulkResult.failedIds ?? []).map(id=>`#${id}`).join(", ") })}`}
        </p>
      )}
      {failureText && <p role="alert">{failureText} {t("c_verifyHold")}</p>}
      {pending && manage && <div role="alertdialog" className="notice" aria-label={t("adm_retryJob")}>
        <strong>#{pending.id} · {pending.action} · {t("adm_user")} #{pending.userId} · {t("adm_server")} #{pending.backendId}</strong>
        <p>{t(pending.action === "suspend" ? "c_retrySuspendScope" : "c_retryScope")}</p>
        <button className="btn primary" disabled={busy} onClick={retry}>{t("adm_confirm")}</button>
        <button className="btn" disabled={busy} onClick={() => review(undefined)}>{t("cancel")}</button>
      </div>}
      {bulk && manage && <div role="alertdialog" className="notice" aria-label={t("adm_retryFailed")}>
        <strong>{t("adm_retryFailedConfirm", { count: bulk.length })}</strong>
        <p>
          {t("adm_retryFailedPanels", {
            panels: [...new Set(bulk.map(j => j.backendId))]
              .sort((a, b) => a - b)
              .map(id => `#${id}`)
              .join(", "),
          })}
        </p>
        <p>{t("adm_retryFailedScope")}</p>
        <button className="btn primary" disabled={busy} onClick={retryBulk}>{t("adm_confirm")}</button>
        <button className="btn" disabled={busy} onClick={() => setBulk(undefined)}>{t("cancel")}</button>
      </div>}
      {!data ? (
        <State failure={failure} />
      ) : (
        <Table
          columns={[
            "#",
            "user",
            "server",
            "action",
            "status",
            "attempts",
            "createdAt",
            "finished",
            "error",
            "nextAttempt",
            "retryJob",
          ]}
          rows={data.jobs.map((j) => [
            j.id,
            j.userId,
            j.backendId,
            j.action,
            t("adm_" + j.status),
            `${j.attempts} / ${j.maxAttempts}`,
            date(j.createdAt),
            date(j.completedAt),
            j.lastError ? t(panelJobError(j.lastError)) : "—",
            j.status === "PENDING" && j.attempts > 0 ? date(j.availableAt) :
              j.recoveryCheckAt ? t("adm_probeAfter", {time: date(j.recoveryCheckAt)}) : "—",
            manage && isRetryable(j) ?
              <button className="btn" disabled={busy || !!pending || !!bulk} onClick={() => {
                report(undefined); reportBulk(undefined); fail(undefined); setBulk(undefined); review(j);
              }}>{t("adm_retryJob")}</button> :
              manage && j.action === "provision" && (j.status === "UNSUPPORTED" || j.status === "FAILED")
                ? <span className="muted">{t("adm_noProvisionRetry")}</span> : "—",
          ])}
        />
      )}
    </section>
  );
}
function Audit({ revision }: { revision: number }) {
  const { t, date } = useUI();
  const { data, failure } = useResource(getAdminAudit, revision);
  const [query, search] = useState("");
  const [failed, filter] = useState(false);
  const term = query.trim().toLowerCase();
  const subject = (
    type: string,
    id: string | null,
    identity?: { displayName: string; email: string | null; role: string } | null,
  ) => identity
    ? <span className="audit-subject"><strong>{identity.displayName}</strong>
        <small>{identity.email ?? identity.role} · #{id}</small></span>
    : <span className="audit-subject"><strong>{type === "admin" ? t("adm_admin") : type === "user" ? t("adm_user") : type === "system" ? t("adm_system") : type}</strong><small>{id ? `#${id}` : "—"}</small></span>;
  const rows = (data?.events ?? []).filter(
    (e) =>
      (!failed || !e.success) &&
      [
        e.action,
        `${e.actorType}:${e.actorId}`,
        `${e.targetType}:${e.targetId}`,
        e.actor?.displayName,
        e.actor?.email,
        e.target?.displayName,
        e.target?.email,
        e.backendId,
      ]
        .join(" ")
        .toLowerCase()
        .includes(term),
  );
  return (
    <section className="card admin-panel">
      <div className="query">
        <input
          type="search"
          value={query}
          onChange={(e) => search(e.target.value)}
          aria-label={t("c_find")}
          placeholder={t("c_find")}
        />
        <button
          className={failed ? "btn active" : "btn"}
          aria-pressed={failed}
          onClick={() => filter(!failed)}
        >
          {t("c_failed")}
        </button>
        <button
          className="btn"
          onClick={() => {
            search("");
            filter(false);
          }}
        >
          {t("c_reset")}
        </button>
      </div>
      <p className="muted" role="status">
        {t("adm_latest")} ·{" "}
        {t("c_shown", {
          visible: rows.length,
          total: data?.events?.length ?? 0,
        })}
      </p>
      {!data ? (
        <State failure={failure} />
      ) : (
        <Table
          columns={[
            "createdAt",
            "actor",
            "action",
            "target",
            "server",
            "success",
          ]}
          rows={rows.map((e) => [
            date(e.createdAt),
            subject(e.actorType, e.actorId, e.actor),
            e.action,
            e.targetType ? subject(e.targetType, e.targetId, e.target) : "—",
            e.backendId,
            t(e.success ? "adm_yes" : "adm_no"),
          ])}
        />
      )}
    </section>
  );
}