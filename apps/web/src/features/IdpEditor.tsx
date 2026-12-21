import { OidcSetup } from "./OidcSetup";
import { useState } from "react";
import { ApiClientError, request } from "../api";
import { useUI } from "../ui";
import { useResource } from "./useResource";

interface Provider {
  id: string;
  label: string;
  revision: string;
  paused: boolean;
  canPause: boolean;
  issuer: string;
  callback: string;
  linkOnly: boolean;
  directory: string | null;
  directoryReady: boolean;
  confidential: boolean;
  groupCount: number;
}
type Change = Pick<Provider, "id" | "label" | "revision" | "paused">;
const path = "/api/admin/idp";
const load = () => request(path) as Promise<{ providers: Provider[] }>;

export function IdpEditor({ busy, lock }: { busy: boolean; lock: (busy: boolean) => void }) {
  const { t, error } = useUI();
  const [revision, reload] = useState(0);
  const { data, failure } = useResource(load, revision);
  const [pending, review] = useState<Change>();
  const [problem, fail] = useState<string>();
  const [saved, report] = useState<string>();

  async function save() {
    if (!pending || busy) return;
    lock(true);
    try {
      const res = await request(path, { method: "POST", body: JSON.stringify(pending) }, true) as { id: string; revision: string };
      if (res?.id !== pending.id || !res.revision || res.revision === pending.revision) throw Error();
      report(res.id);
      reload(n => n + 1);
    } catch (e) {
      fail(e instanceof ApiClientError && e.code === "CONFLICT" ? t("c_conflict") : error(e));
    } finally { review(undefined); lock(false); }
  }
  if (failure) return <p role="alert">{error(failure)}</p>;
  if (!data) return <p role="status">{t("loading")}</p>;
  return <section className="idp-editor">
    <OidcSetup busy={busy || !!pending} lock={lock} />
    <p className="muted">{t("idp_scope")}</p>
    {saved && <p className="notice" role="status">{t("idp_saved")} · {saved}</p>}
    {problem && <p role="alert">{problem}</p>}
    {data.providers.map(p => {
      const fallback = p.id === "default" ? t("signIn") : p.id;
      const unavailable = p.linkOnly && !p.directoryReady;
      return <section className="card" key={`${p.id}:${p.revision}`}>
        <div className="toolbar">
          <h3>{p.id}</h3>
          <strong>{t(p.paused ? "idp_paused" : unavailable ? "idp_unlisted" : "idp_listed")}</strong>
        </div>
        <dl>
          <dt>Issuer</dt><dd>{p.issuer}</dd>
          <dt>Callback</dt><dd>{p.callback}</dd>
          <dt>{t("idp_mode")}</dt><dd>{t(p.linkOnly ? "idp_linkOnly" : "idp_primary")} · {p.confidential ? "client_secret_post" : "PKCE"}</dd>
          <dt>{t("idp_directory")}</dt><dd>{p.directory ?? "—"}</dd>
          {!p.linkOnly && <><dt>{t("idp_groups")}</dt><dd>{p.groupCount}</dd></>}
        </dl>
        {!p.linkOnly && p.groupCount === 0 && <p className="notice">{t("idp_noGroups")}</p>}
        {unavailable && <p className="notice">{t("idp_noDirectory")}</p>}
        <form onSubmit={event => {
          event.preventDefault();
          if (busy || pending) return;
          const fields = new FormData(event.currentTarget);
          review({id: p.id, revision: p.revision, label: String(fields.get("label") ?? "").trim(), paused: fields.has("paused")});
          fail(undefined); report(undefined);
        }}>
          <fieldset disabled={busy || !!pending}>
            <label>{t("idp_label")}<input name="label" maxLength={64} defaultValue={p.label} placeholder={fallback} /></label>
            <label><input name="paused" type="checkbox" disabled={!p.canPause} defaultChecked={p.paused} />
              {t(p.canPause ? "idp_pause" : "idp_protected")}</label>
            <button className="btn" type="submit">{t("idp_review")}</button>
          </fieldset>
        </form>
        {pending?.id === p.id && <div className="notice" role="alertdialog" aria-label={t("idp_review")}>
          <strong>{p.id} · {pending.label || fallback}</strong>
          <p>{t(pending.paused ? "idp_pause" : "idp_allow")} · {p.issuer}</p>
          <p>{t("idp_effect")}</p>
          <div className="toolbar">
            <button className="btn primary" disabled={busy} onClick={save}>{t("adm_confirm")}</button>
            <button className="btn" disabled={busy} onClick={() => review(undefined)}>{t("cancel")}</button>
          </div>
        </div>}
      </section>;
    })}
  </section>;
}
