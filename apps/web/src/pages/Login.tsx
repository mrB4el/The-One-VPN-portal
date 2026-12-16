import React from "react";

/**
 * Login view. The OIDC authorization itself happens on the backend:
 * the button performs a top-level navigation to GET /auth/login, which
 * redirects to the IdP and finally sets the HttpOnly session cookie.
 *
 * Note for operators: POST_LOGIN_REDIRECT on the backend should point at
 * this SPA (e.g. http://localhost:5173/#/me), otherwise the browser lands
 * on a backend path after the callback.
 */
export function LoginPage(props: { apiBase: string; loginUrl: (provider?: string) => string }): React.JSX.Element {
  const { apiBase, loginUrl } = props;
  return (
    <main className="page narrow">
      <h1>The One VPN Portal</h1>
      <p className="muted">
        Вход выполняется через корпоративный IdP (OIDC authorization code + PKCE).
        Сессия — HttpOnly cookie на <code>{apiBase}</code>.
      </p>
      <a className="btn primary" href={loginUrl()}>Войти</a>
      <p className="muted small">
        Если настроено несколько IdP, используйте адрес
        <code> {apiBase}/auth/login?provider=&lt;id&gt;</code> напрямую.
      </p>
    </main>
  );
}