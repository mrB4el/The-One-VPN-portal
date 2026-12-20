import React, { useCallback, useState } from "react";
import {
  getAdminUsers,
  getAdminJobs,
  getAdminPanels,
  getAdminAudit,
  getAdminUser,
  blockUser,
  unblockUser,
  resyncUser,
  type ActionResponse,
} from "../api";
import { getAdminSummary } from "../api";
import { useResource } from "../features/useResource";
import { useUI } from "../ui";
import { UsersRound, UserLock, Clock3, CircleAlert } from "lucide-react";
const metrics = {
  total: UsersRound,
  blocked: UserLock,
  pending: Clock3,
  failed: CircleAlert,
};
function Summary({ revision }: { revision: number }) {
  const { t, error } = useUI();
  const { data, failure } = useResource(getAdminSummary, revision);
  if (failure) return <p role="alert">{error(failure)}</p>;
  if (!data) return <p role="status">{t("loading")}</p>;
  return (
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
const tabs = ["users", "panels", "jobs", "audit"] as const;
import { XuiEditor } from "../features/XuiEditor";
export function AdminPage({manage}: { manage?: boolean; onSignOut: () => Promise<void> }) {
  const { t } = useUI();
  const [tab, go] = useState<(typeof tabs)[number]>("users");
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
      <Summary revision={revision} />
      <nav className="toolbar" aria-label={t("adminArea")}>
        {tabs.map((key) => (
          <button
            key={key}
            className={tab === key ? "btn active" : "btn"}
            aria-pressed={tab === key}
            disabled={busy}
            onClick={() => go(key)}
          >
            {t("adm_" + key)}
          </button>
        ))}
      </nav>
      {tab === "users" ? (
        <UsersTab {...{ revision, refresh, busy, lock }} />
      ) : tab === "panels" ? (
        <>
          <Panels revision={revision} />
          {manage && <XuiEditor key={revision} refresh={refresh} />}
        </>
      ) : tab === "jobs" ? (
        <Jobs revision={revision} />
      ) : (
        <Audit revision={revision} />
      )}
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
  revision,
  refresh,
  busy,
  lock,
}: {
  busy: boolean;
  lock: (v: boolean) => void;
  revision: number;
  refresh: () => void;
}): React.JSX.Element {
  const { t, date } = useUI();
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
    action: Action;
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
          <strong>
            #{result.response.userId} · {t("adm_" + result.action)}
          </strong>{" "}
          {result.response.status && t("status_" + result.response.status)} ·{" "}
          {t("adm_added")}: {result.response.jobsEnqueued ?? "—"}.{" "}
          {result.response.replayed && t("adm_repeat")}{" "}
          {result.response.note &&
            result.response.jobsEnqueued === 0 &&
            t(result.action === "sync" ? "adm_noEnabled" : "adm_none")}{" "}
          {result.action === "unblock" && t("adm_reauth")} {t("adm_warning")}
        </p>
      )}
      {id !== undefined && (
        <Detail
          key={`${id}:${revision}`}
          {...{ id, revision, busy, lock }}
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
          <Table
            columns={[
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
            rows={visible.map((r) => [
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
                aria-expanded={id === r.id}
                onClick={() => {
                  report(undefined);
                  select(r.id);
                }}
              >
                {t("adm_details")}
              </button>,
            ])}
          />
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
function Detail({
  id,
  revision,
  busy,
  lock,
  close,
  done,
}: {
  id: number;
  revision: number;
  busy: boolean;
  lock: (v: boolean) => void;
  close: () => void;
  done: (action: Action, response: ActionResponse) => void;
}) {
  const { t, date, error } = useUI();
  const load = useCallback(() => getAdminUser(id), [id]);
  const { data: u, failure } = useResource(load, revision);
  const [pending, ask] = useState<Action>();
  const [problem, setProblem] = useState<unknown>();
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    ref.current?.focus();
  }, []);
  async function confirm(action: Action) {
    if (busy) return;
    lock(true);
    setProblem(undefined);
    try {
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
          {pending ? (
            <div role="alertdialog" aria-label={t("adm_" + pending)}>
              <strong>
                {t("adm_" + pending)} · {u.displayName} (#{id})
              </strong>
              <p>
                {t("adm_warning")} {pending === "unblock" && t("adm_reauth")}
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
              b.lastError ? t("adm_yes") : "—",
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
            ]}
            rows={u.devices.map((d) => [
              d.backendId,
              d.protocol,
              d.policy,
              d.title,
              d.desiredStatus,
              d.confirmedStatus,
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
              j.lastError ? t("adm_yes") : "—",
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
  return <section className="card">
    {data.panels.some(p => p.kind === "3xui") && <p className="notice">{t("adm_panelWarning")}</p>}
    <Table columns={["#", "server", "panelKind", "panelEnabled", "assign", "panelQueued", "panelIssues"]}
      rows={data.panels.map(p => [p.id, p.name, p.kind, t(p.enabled ? "adm_yes" : "adm_no"), p.assignments, p.queued, p.issues])} />
  </section>;
}

function Jobs({ revision }: { revision: number }) {
  const { t, date } = useUI();
  const [status, set] = useState("");
  const load = useCallback(() => getAdminJobs(status || undefined), [status]);
  const { data, failure } = useResource(load, revision);
  return (
    <section className="card admin-panel">
      <div className="toolbar">
        <select
          aria-label={t("adm_status")}
          value={status}
          onChange={(e) => set(e.target.value)}
        >
          <option value="">{t("adm_all")}</option>
          {jobStates.map((s) => (
            <option key={s} value={s}>
              {t("adm_" + s)}
            </option>
          ))}
        </select>
        <span className="muted">{t("adm_queue")}</span>
      </div>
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
          ]}
          rows={data.jobs.map((j) => [
            j.id,
            j.userId,
            j.backendId,
            j.action,
            t("adm_" + j.status),
            j.attempts,
            date(j.createdAt),
            date(j.completedAt),
            j.lastError ? t("adm_yes") : "—",
          ])}
        />
      )}
    </section>
  );
}
function Audit({ revision }: { revision: number }) {
  const { t, date } = useUI();
  const { data, failure } = useResource(getAdminAudit, revision);
  return (
    <section className="card admin-panel">
      <p className="muted">{t("adm_latest")}</p>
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
          rows={data.events.map((e) => [
            date(e.createdAt),
            `${e.actorType}:${e.actorId}`,
            e.action,
            `${e.targetType}:${e.targetId}`,
            e.backendId,
            t(e.success ? "adm_yes" : "adm_no"),
          ])}
        />
      )}
    </section>
  );
}