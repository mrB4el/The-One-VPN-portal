import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  blockUser,
  getAdminAudit,
  getAdminJobs,
  getAdminUser,
  getAdminUsers,
  resyncUser,
  unblockUser,
  type AdminUserDetail,
  type AdminUserRow,
  type AuditRow,
  type ActionResponse,
  type SyncJobRow,
} from "../api";

type Tab = "users" | "jobs" | "audit";

function fmtDate(iso: string | null): string {
  if (iso === null) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString("ru-RU");
}

const JOB_STATUS_LABEL: Record<string, string> = {
  PENDING: "ожидает",
  RUNNING: "выполняется",
  DONE: "выполнено",
  FAILED: "ошибка",
  UNSUPPORTED: "не поддерживается",
  SUPERSEDED: "заменена",
};

/**
 * Operator/Admin UI (§19). Read tables + honest mutations: block/unblock
 * and resync return the server's own notes — the UI never claims VPN
 * termination that the response does not confirm.
 */
export function AdminPage(props: { onSignOut: () => Promise<void> }): React.JSX.Element {
  const { onSignOut } = props;
  const [tab, setTab] = useState<Tab>("users");

  return (
    <main className="page">
      <header className="page-header">
        <h1>Администрирование</h1>
        <nav>
          <button className={tab === "users" ? "btn active" : "btn"} onClick={() => setTab("users")}>
            Пользователи
          </button>
          <button className={tab === "jobs" ? "btn active" : "btn"} onClick={() => setTab("jobs")}>
            Задачи
          </button>
          <button className={tab === "audit" ? "btn active" : "btn"} onClick={() => setTab("audit")}>
            Аудит
          </button>

        </nav>
      </header>

      {tab === "users" ? <UsersTab /> : null}
      {tab === "jobs" ? <JobsTab /> : null}
      {tab === "audit" ? <AuditTab /> : null}
    </main>
  );
}

// ---------- users ----------

function UsersTab(): React.JSX.Element {
  const [rows, setRows] = useState<AdminUserRow[]>([]);
  const [total, setTotal] = useState(0);
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<AdminUserDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [actionResult, setActionResult] = useState<{ userId: number; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getAdminUsers();
      setRows(res.users);
      setTotal(res.total);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unknown error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (q === "") return rows;
    return rows.filter((r) =>
      r.displayName.toLowerCase().includes(q) ||
      (r.email ?? "").toLowerCase().includes(q) ||
      r.groups.some((g) => g.toLowerCase().includes(q)) ||
      r.status.toLowerCase().includes(q),
    );
  }, [rows, filter]);

  const [pending, ask] = useState<{label:string; run:()=>Promise<ActionResponse>} | null>(null);
  const openDetail = useCallback(async (id: number) => {
    ask(null);
    setDetailError(null);
    try {
      setSelected(await getAdminUser(id));
    } catch (e) {
      setDetailError(e instanceof Error ? e.message : "Unknown error");
      setSelected(null);
    }
  }, []);

  const [busy, setBusy] = useState(false);
  const runAction = useCallback(async (
    label: string,
    fn: () => Promise<ActionResponse>,
  ) => {
    try {
      setBusy(true);
      const res = await fn();
      const parts: string[] = [`статус: ${res.status ?? "—"}`];
      if (res.jobsEnqueued !== undefined) parts.push(`задач в очереди: ${res.jobsEnqueued}`);
      if (res.replayed === true) parts.push("повтор того же ключа — задачи не дублируются");
      if (res.note !== undefined) parts.push(res.note);
      setActionResult({ userId: res.userId, text: `${label}: ${parts.join("; ")}` });
      ask(null);
      setSelected(null);
      await load();
    } catch (e) {
      setActionResult({ userId: -1, text: `${label}: ошибка — ${e instanceof Error ? e.message : "unknown"}` });
    } finally {
      setBusy(false);
    }
  }, [load]);

  return (
    <section className="card">
      <div className="toolbar">
        <input
          className="input"
          placeholder="Фильтр: имя, email, группа, статус…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <button className="btn" onClick={() => void load()}>Обновить</button>
        <span className="muted small">{visible.length} из {total}</span>
      </div>

      {error !== null ? <p className="error-text">{error}</p> : null}
      {loading ? <p className="muted">Загрузка…</p> : null}

      <table className="table">
        <thead>
          <tr>
            <th>#</th><th>Имя</th><th>Email</th><th>Роль</th><th>Статус</th>
            <th>Политика</th><th>Блок</th><th>Группы</th><th>Последний вход</th><th></th>
          </tr>
        </thead>
        <tbody>
          {visible.map((r) => (
            <tr key={r.id}>
              <td>{r.id}</td>
              <td>{r.displayName}</td>
              <td>{r.email}</td>
              <td>{r.role}</td>
              <td>{r.status}</td>
              <td>{r.enabledByPolicy ? "вкл" : "выкл"}</td>
              <td>{r.adminBlocked ? "да" : "нет"}{r.disabledReason !== null ? ` (${r.disabledReason})` : ""}</td>
              <td>{r.groups.join(", ") || "—"}</td>
              <td>{fmtDate(r.lastSeenAt)}</td>
              <td><button className="btn small" disabled={busy || !!pending} onClick={() => void openDetail(r.id)}>Детали</button></td>
            </tr>
          ))}
        </tbody>
      </table>

      {detailError !== null ? <p className="error-text">{detailError}</p> : null}

      {selected !== null ? (
        <div className="card sub">
          <h3>{selected.displayName} <span className="muted small">(id {selected.id})</span></h3>
          <dl className="facts">
            <div><dt>IdP</dt><dd className="mono">{selected.issuer}</dd></div>
            <div><dt>Subject</dt><dd className="mono">{selected.subject}</dd></div>
            <div><dt>Статус</dt><dd>{selected.status}</dd></div>
            <div><dt>Группы</dt><dd>{selected.groups.join(", ") || "—"}</dd></div>
          </dl>

          <h4>Назначения backend</h4>
          {selected.backendUsers.length === 0 ? (
            <p className="muted small">Назначений нет.</p>
          ) : (
            <table className="table">
              <thead><tr><th>Backend</th><th>Ресурс</th><th>Желаемый</th><th>Подтверждённый</th><th>Синхр.</th><th>Ошибка</th></tr></thead>
              <tbody>
                {selected.backendUsers.map((b) => (
                  <tr key={b.backendId}>
                    <td>{b.backendId}</td>
                    <td className="mono">{b.externalResourceId}</td>
                    <td>{b.desiredStatus}</td>
                    <td>{b.confirmedStatus ?? "—"}</td>
                    <td>{fmtDate(b.lastSyncedAt)}</td>
                    <td>{b.lastError ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <h4>Устройства</h4>
          {selected.devices.length === 0 ? (
            <p className="muted small">Устройств нет (worker ещё не выдаёт доступ — Phase 2).</p>
          ) : (
            <table className="table">
              <thead><tr><th>Backend</th><th>Протокол</th><th>Политика</th><th>Заголовок</th><th>Желаемый</th><th>Подтверждённый</th></tr></thead>
              <tbody>
                {selected.devices.map((d, i) => (
                  <tr key={i}>
                    <td>{d.backendId}</td><td>{d.protocol}</td><td>{d.policy}</td>
                    <td>{d.title}</td><td>{d.desiredStatus}</td><td>{d.confirmedStatus ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <h4>Последние задачи</h4>
          {selected.recentJobs.length === 0 ? (
            <p className="muted small">Задач нет.</p>
          ) : (
            <table className="table">
              <thead><tr><th>#</th><th>Действие</th><th>Статус</th><th>Попытки</th><th>Создана</th><th>Ошибка</th></tr></thead>
              <tbody>
                {selected.recentJobs.map((j) => (
                  <tr key={j.id}>
                    <td>{j.id}</td><td>{j.action}</td><td>{JOB_STATUS_LABEL[j.status] ?? j.status}</td>
                    <td>{j.attempts}</td><td>{fmtDate(j.createdAt)}</td><td>{j.lastError ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {pending ? <div className="notice" role="alertdialog" aria-label={pending.label}>
            <p><strong>{pending.label}</strong> · {selected.displayName} (#{selected.id})</p>
            <p>Изменение статуса в портале не подтверждает изменение доступа на VPN-сервере.</p>
            <div className="toolbar">
              <button className="btn" disabled={busy} onClick={() => ask(null)}>Отмена</button>
              <button className="btn primary" disabled={busy} onClick={() => void runAction(pending.label, pending.run)}>Подтвердить</button>
            </div>
          </div> : <div className="toolbar">
            <button className="btn" onClick={() => ask(selected.adminBlocked
              ? {label:"Снять блок",run:()=>unblockUser(selected.id)}
              : {label:"Заблокировать",run:()=>blockUser(selected.id)})}>
              {selected.adminBlocked ? "Снять блок" : "Заблокировать"}
            </button>
            <button className="btn" onClick={() => ask({label:"Синхронизировать",run:()=>resyncUser(selected.id)})}>Синхронизировать</button>
            <button className="btn small" onClick={() => setSelected(null)}>Закрыть</button>
          </div>}
        </div>
      ) : null}

      {actionResult !== null ? (
        <p className="muted small result-line">{actionResult.text}</p>
      ) : null}
    </section>
  );
}

// ---------- jobs ----------

const JOB_STATUSES = Object.keys(JOB_STATUS_LABEL);

function JobsTab(): React.JSX.Element {
  const [status, setStatus] = useState<string>("");
  const [jobs, setJobs] = useState<SyncJobRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getAdminJobs(status === "" ? undefined : status);
      setJobs(res.jobs);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unknown error");
    } finally {
      setLoading(false);
    }
  }, [status]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="card">
      <div className="toolbar">
        <select className="input" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">все</option>
          {JOB_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <button className="btn" onClick={() => void load()}>Обновить</button>
        <span className="muted small">
          Worker не реализован — задачи честно остаются в очереди (Phase 2).
        </span>
      </div>

      {error !== null ? <p className="error-text">{error}</p> : null}
      {loading ? <p className="muted">Загрузка…</p> : null}

      <table className="table">
        <thead>
          <tr><th>#</th><th>User</th><th>Backend</th><th>Действие</th><th>Статус</th><th>Попытки</th><th>Создана</th><th>Завершена</th><th>Ошибка</th></tr>
        </thead>
        <tbody>
          {jobs.map((j) => (
            <tr key={j.id}>
              <td>{j.id}</td><td>{j.userId}</td><td>{j.backendId}</td><td>{j.action}</td>
              <td>{JOB_STATUS_LABEL[j.status] ?? j.status}</td><td>{j.attempts}</td>
              <td>{fmtDate(j.createdAt)}</td><td>{fmtDate(j.completedAt)}</td>
              <td>{j.lastError ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

// ---------- audit ----------

function AuditTab(): React.JSX.Element {
  const [events, setEvents] = useState<AuditRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      setLoading(true);
      try {
        const res = await getAdminAudit();
        setEvents(res.events);
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Unknown error");
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  return (
    <section className="card">
      <div className="toolbar">
        <span className="muted small">Последние 50 событий</span>
      </div>

      {error !== null ? <p className="error-text">{error}</p> : null}
      {loading ? <p className="muted">Загрузка…</p> : null}

      <table className="table">
        <thead>
          <tr><th>Когда</th><th>Кем</th><th>Действие</th><th>Объект</th><th>Backend</th><th>Успех</th></tr>
        </thead>
        <tbody>
          {events.map((e) => (
            <tr key={e.id}>
              <td>{fmtDate(e.createdAt)}</td>
              <td>{e.actorType}:{e.actorId}</td>
              <td className="mono">{e.action}</td>
              <td>{e.targetType}:{e.targetId}</td>
              <td>{e.backendId ?? "—"}</td>
              <td>{e.success ? "да" : "нет"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}