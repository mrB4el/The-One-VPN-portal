import { useState } from "react";
import { KeyRound } from "lucide-react";
import type { MeUser } from "../api";
import { useUI } from "../ui";
import { changeLink, identities, preview, type Identity } from "./portal";
import { useResource } from "./useResource";

export function Identities() {
  const { t, error } = useUI();
  const { data, failure } = useResource(identities);
  const [target, set] = useState<Identity>();
  const [busy, lock] = useState(false);
  const [message, notify] = useState("");
  async function start(p: Identity) {
    lock(true);
    notify("");
    try {
      await changeLink(p.id, p.linked ? "unlink" : "link");
    } catch (e) {
      notify(error(e));
      lock(false);
    }
  }
  if (!failure && !data?.identities?.length) return null;
  return (
    <section className="card">
      <h2>{t("security")}</h2>
      {failure ? (
        <p role="alert">{error(failure)}</p>
      ) : (
        data?.identities.map((p) => (
          <div key={p.id} className="device">
            <KeyRound size={19} />
            <div>
              <strong>{p.name}</strong>
              <small>{t(p.linked ? "linked" : "unlinked")}</small>
            </div>
            <button
              className="btn"
              disabled={busy}
              onClick={() => {
                notify("");
                set(p);
              }}
            >
              {t(p.linked ? "unlink" : "link")}
            </button>
          </div>
        ))
      )}
      {target && (
        <div className="notice">
          <strong>{target.name}</strong>
          <p>{t(target.linked ? "unlinkWarning" : "linkHint")}</p>
          <div className="toolbar">
            <button
              className="btn"
              disabled={busy}
              onClick={() => set(undefined)}
            >
              {t("cancel")}
            </button>
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => void start(target)}
            >
              {t(busy ? "loading" : "continue")}
            </button>
          </div>
          {message && (
            <p role="alert" className="error-text">
              {message}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
export function ConfirmPage({
  user,
  done,
}: {
  user: MeUser;
  done: () => void;
}) {
  const { t, error } = useUI();
  const { data, failure } = useResource(preview);
  const [busy, lock] = useState(false);
  const [message, notify] = useState("");
  async function confirm() {
    if (!data?.confirmation || busy) return;
    lock(true);
    try {
      await changeLink(data.provider, "confirm", data.confirmation);
      done();
    } catch (e) {
      notify(error(e));
    }
  }
  return (
    <main className="narrow">
      <section className="card">
        <h1>{t("reviewLink")}</h1>
        {failure || message ? (
          <p role="alert" className="error-text">
            {message || error(failure)}
          </p>
        ) : !data ? (
          <p>{t("loading")}</p>
        ) : (
          <>
            <dl>
              <dt>{t("confirmOwner")}</dt>
              <dd>{user.displayName}</dd>
              <dt>{t("provider")}</dt>
              <dd>{data.provider}</dd>
            </dl>
            <strong>{data.displayName}</strong>
            <p>{data.email}</p>
            <p>{t("linkWarning")}</p>
            <button
              className="btn primary"
              disabled={busy || !data.confirmation}
              onClick={() => void confirm()}
            >
              {t(busy ? "loading" : "linkConfirm")}
            </button>
          </>
        )}
        <a className="btn" href="#/me">
          {t("back")}
        </a>
      </section>
    </main>
  );
}
