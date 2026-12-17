import React, { useCallback, useEffect, useState } from "react";
import {
  API_BASE,
  ApiClientError,
  clearCsrfToken,
  getMe,
  loginUrl,
  logout,
  setCsrfToken,
  type MeUser,
} from "./api";
import { LoginPage } from "./pages/Login";
import { MePage } from "./pages/Me";
import { AdminPage } from "./pages/Admin";

type Route = "login" | "me" | "admin";

function routeFromHash(): Route {
  const hash = window.location.hash.replace(/^#\/?/, "");
  if (hash === "me" || hash === "admin" || hash === "login") return hash as Route;
  return "login";
}

export interface Session {
  user: MeUser;
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(routeFromHash());
  useEffect(() => {
    const onHash = () => setRoute(routeFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  return route;
}

export function navigate(route: Route): void {
  window.location.hash = `#/${route}`;
}

/**
 * Loads the session once and exposes it app-wide. 401 SESSION_REQUIRED /
 * SESSION_EXPIRED means "not authenticated" and routes to the login view.
 */
export function useSession(): {
  session: Session | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
} {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const me = await getMe();
      setCsrfToken(me.csrfToken);
      setSession({ user: me.user });
      setError(null);
    } catch (e) {
      if (e instanceof ApiClientError && (e.httpStatus === 401)) {
        clearCsrfToken();
        setSession(null);
        setError(null);
      } else {
        clearCsrfToken();
        setSession(null);
        setError(e instanceof Error ? e.message : "Unknown error");
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const expire = () => {
      clearCsrfToken();
      setSession(null);
      setError(null);
    };
    window.addEventListener("portal:expired", expire);
    void refresh();
    return () => window.removeEventListener("portal:expired", expire);
  }, [refresh]);

  const signOut = useCallback(async () => {
    try {
      await logout();
    } catch (e) {
      if (!(e instanceof ApiClientError && e.httpStatus === 401)) {
        setError(`Выход не подтверждён: ${e instanceof Error ? e.message : "ошибка сети"}`);
      }
      return;
    }
    setSession(null);
    clearCsrfToken();
    navigate("login");
  }, []);

  return { session, loading, error, refresh, signOut };
}

export default function App(): React.JSX.Element {
  const route = useRoute();
  const { session, loading, error, refresh, signOut } = useSession();

  if (loading) {
    return <main className="page"><p className="muted">Загрузка…</p></main>;
  }

  if (error !== null) {
    return (
      <main className="page">
        <h1>Ошибка</h1>
        <p className="error-text">{error}</p>
        <button className="btn" onClick={() => void (session ? signOut() : refresh())}>Повторить</button>
      </main>
    );
  }

  if (session === null) {
    return <LoginPage apiBase={API_BASE} loginUrl={loginUrl} />;
  }

  if (route === "admin") {
    if (session.user.role !== "ADMIN" && session.user.role !== "OPERATOR") {
      return (
        <main className="page">
          <h1>Администрирование</h1>
          <p className="error-text">Требуется роль OPERATOR или ADMIN.</p>
          <button className="btn" onClick={() => navigate("me")}>Назад</button>
        </main>
      );
    }
    return <AdminPage onSignOut={signOut} />;
  }

  return <MePage user={session.user} onSignOut={signOut} />;
}