import React, { useEffect, useState } from "react";
import { getAccess, type AccessResponse, type MeUser } from "../api";


function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("ru-RU");
}

const STATUS_LABEL: Record<string, string> = {
  ACTIVE: "Активен",
  PROVISIONING: "Подготовка доступа",
  BLOCKED: "Заблокирован",
  DISABLED: "Отключён (нужен повторный вход)",
  FAILED: "Ошибка",
};

/**
 * User page (§19 /me): identity state, granting group, VPN state,
 * last confirmed sync. Never shows backend internals, tokens or other
 * users — the API contract itself guarantees that.
 */
export function MePage(props: { user: MeUser; onSignOut: () => Promise<void> }): React.JSX.Element {
  const { user, onSignOut } = props;
  const [access, setAccess] = useState<AccessResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [revision, reload] = useState(0);
  useEffect(() => {
    let current = true;
    setAccess(null);
    void (async () => {
      try {
        const result = await getAccess();
        if (!current) return;
        setAccess(result);
        setError(null);
      } catch (e) {
        if (!current) return;
        setError(e instanceof Error ? e.message : "Unknown error");
      }
    })();
    return () => { current = false; };
  }, [revision]);

  return (
    <main className="page">
      <header className="page-header">
        <h1>Личный кабинет</h1>
        <nav>
          {user.role === "ADMIN" || user.role === "OPERATOR" ? (
            <a className="btn" href="#/admin">Администрирование</a>
          ) : null}
          <button className="btn" onClick={() => void onSignOut()}>Выйти</button>
        </nav>
      </header>

      <section className="card">
        <h2>Пользователь</h2>
        <dl className="facts">
          <div><dt>Имя</dt><dd>{user.displayName}</dd></div>
          <div><dt>Email</dt><dd>{user.email}</dd></div>
          <div><dt>Роль</dt><dd>{user.role}</dd></div>
          <div><dt>Статус</dt><dd>{STATUS_LABEL[user.status] ?? user.status}</dd></div>
        </dl>
      </section>

      <section className="card">
        <h2>Доступ к VPN</h2>
        {error !== null ? (
          <p className="error-text">{error}</p>
        ) : access === null ? (
          <p className="muted">Загрузка…</p>
        ) : (
          <>
            <p className={access.allowed ? "ok-text" : "warn-text"}>
              {access.allowed ? "Доступ разрешён" : "Доступ запрещён"}
              {access.reason ? ` (${access.reason})` : ""}
            </p>
            <dl className="facts">
              <div><dt>Группа доступа</dt><dd>{access.matchedGroup ?? "—"}</dd></div>
              <div><dt>Политика</dt><dd>{access.enabledByPolicy ? "включена" : "выключена"}</dd></div>
              <div><dt>Последняя проверка</dt><dd>{fmtDate(access.lastSeenAt)}</dd></div>
            </dl>
            <p className="muted small">{access.note}</p>
          </>
        )}
      </section>

      <section className="card">
        <h2>Подключение</h2>
        <p className="muted">
          Ссылка и QR-код для подключения пока недоступны.
        </p>
        <button className="btn" onClick={() => reload(n => n + 1)}>Обновить</button>
      </section>
    </main>
  );
}