import { useState } from "react";
import { ArrowRight, KeyRound } from "lucide-react";
import { loginUrl } from "../api";
import { providers } from "../features/portal";
import { useResource } from "../features/useResource";
import { useUI } from "../ui";

export function LoginPage({ changed }: { changed: boolean }) {
  const { t, error } = useUI();
  const [revision, retry] = useState(0);
  const { data, failure } = useResource(providers, revision);
  return (
    <main className="login-panel">
      <div className="login-art" aria-hidden="true">
        <div className="orbit">
          <KeyRound size={52} strokeWidth={1.4} />
        </div>
      </div>
      <section>
        <p className="eyebrow">{t("corporate")}</p>
        <h1>{t("welcome")}</h1>
        <p className="muted">{changed ? t("relogin") : t("choose")}</p>
        {failure ? (
          <>
            <p className="error-text" role="alert">
              {error(failure)}
            </p>
            <button className="btn" onClick={() => retry((v) => v + 1)}>
              {t("retry")}
            </button>
          </>
        ) : !data ? (
          <p>{t("loading")}</p>
        ) : data.providers?.length ? (
          data.providers.map((p) => (
            <a className="btn primary sso" href={loginUrl(p.id)} key={p.id}>
              {p.id === "default" && p.name.toLowerCase() === "default" ? t("signIn") : p.name}
              <ArrowRight size={19} />
            </a>
          ))
        ) : (
          <p role="alert">{t("noProviders")}</p>
        )}
      </section>
    </main>
  );
}
