import { useState } from "react";
import { ApiClientError, request } from "../api";
import { useUI } from "../ui";
import { useResource } from "./useResource";

type Change = { revision: number; limitSeconds: number | null };
type Policy = Change & { serverSeconds: number; effectiveSeconds: number };
const path = "/api/admin/security";
const load = () => request(path) as Promise<Policy>;

function LocalPassword({busy,lock}: {busy:boolean;lock:(value:boolean)=>void}) {
  const {t} = useUI();
  const [problem, fail] = useState<string>();
  return <form method="post" onSubmit={async e => {
    e.preventDefault();
    if (busy) return;
    const form = e.currentTarget;
    const fields = new FormData(form);
    const newPassword = fields.get("newPassword");
    if (fields.get("confirm") !== newPassword) return fail(t("pw_match"));
    const body = JSON.stringify({currentPassword:fields.get("currentPassword"),newPassword});
    form.reset(); fail(undefined); lock(true);
    try {
      await request("/api/admin/password", {method:"POST",body}, true);
      location.reload();
    } catch { fail(t("pw_error")); lock(false); }
  }}>
    <h3>{t("pw_title")}</h3>
    <label>{t("pw_current")}<input type="password" name="currentPassword" autoComplete="current-password" required maxLength={256}/></label>
    <label>{t("pw_new")}<input type="password" name="newPassword" autoComplete="new-password" required minLength={16} maxLength={256}/></label>
    <label>{t("pw_confirm")}<input type="password" name="confirm" autoComplete="new-password" required minLength={16} maxLength={256}/></label>
    {problem && <p role="alert">{problem}</p>}
    <button className="btn" disabled={busy}>{t("pw_save")}</button>
  </form>;
}

export function SecurityEditor({ busy, lock }: { busy: boolean; lock: (busy: boolean) => void }) {
  const { t, error } = useUI();
  const [version, reload] = useState(0);
  const { data, failure } = useResource(load, version);
  const [pending, review] = useState<Change>();
  const [problem, fail] = useState<string>();
  const [saved, report] = useState(false);

  async function save() {
    if (!pending || busy) return;
    lock(true);
    try {
      const res = await request(path, { method: "POST", body: JSON.stringify(pending) }, true) as Change;
      if (res?.revision !== pending.revision + 1 || res.limitSeconds !== pending.limitSeconds) throw Error();
      report(true);
      reload(n => n + 1);
    } catch (e) {
      fail(e instanceof ApiClientError && e.code === "CONFLICT" ? t("c_conflict") : error(e));
    } finally { review(undefined); lock(false); }
  }
  if (failure) return <p role="alert">{error(failure)}</p>;
  if (!data) return <p role="status">{t("loading")}</p>;
  const max = Math.min(data.serverSeconds, 2147483647);
  function propose(limitSeconds: number | null) {
    if (!data || busy || pending) return;
    report(false); fail(undefined);
    review({ revision: data.revision, limitSeconds });
  }
  return <section className="card idp-editor">
    <LocalPassword busy={busy} lock={lock} />
    <h3>{t("sec_title")}</h3>
    <p>{t("sec_scope")}</p>
    <dl>
      <dt>{t("sec_server")}</dt><dd>{data.serverSeconds} {t("sec_unit")}</dd>
      <dt>{t("sec_current")}</dt><dd><strong>{data.effectiveSeconds} {t("sec_unit")}</strong></dd>
    </dl>
    {problem && <p role="alert">{problem}</p>}
    {saved && <p className="notice" role="status">{t("sec_saved")}</p>}
    <form key={data.revision} onSubmit={event => {
      event.preventDefault();
      propose(Number(new FormData(event.currentTarget).get("limitSeconds")));
    }}>
      <fieldset disabled={busy || !!pending}>
        {max >= 900 && <>
          <label>{t("sec_limit")} (900–{max})
            <input name="limitSeconds" type="number" min={900} max={max} required
              defaultValue={data.limitSeconds ?? ""} />
          </label>
          <button type="submit" className="btn">{t("idp_review")}</button>
        </>}
        {data.limitSeconds !== null && <button className="btn" type="button" onClick={() => propose(null)}>{t("sec_reset")}</button>}
      </fieldset>
    </form>
    {pending && <div role="alertdialog" className="notice" aria-label={t("idp_review")}>
      <strong>{pending.limitSeconds === null ? t("sec_reset") : t("sec_current")}: {data.effectiveSeconds} → {pending.limitSeconds ?? data.serverSeconds} {t("sec_unit")}</strong>
      <p>{t("sec_scope")}</p>
      <div className="toolbar">
        <button className="btn primary" disabled={busy} onClick={save}>{t("adm_confirm")}</button>
        <button className="btn" disabled={busy} onClick={() => review(undefined)}>{t("cancel")}</button>
      </div>
    </div>}
  </section>;
}
