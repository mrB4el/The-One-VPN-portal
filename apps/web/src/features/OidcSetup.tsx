import { useState } from "react";
import { request } from "../api";
import { useUI } from "../ui";
import { useResource } from "./useResource";

const path = "/api/admin/oidc";
const defaults = { issuer: "", clientId: "", scopes: "openid profile email", groupsClaim: "groups", allowedGroups: "", roleMap: "" };
interface Setup {
  source: "database" | "environment" | "localOnly";
  settings: typeof defaults | null;
  callback: string;
  revision: number;
  pending: boolean;
  hasSecret: boolean;
  canEncrypt: boolean;
}
const load = () => request(path) as Promise<Setup>;

export function OidcSetup({ busy, lock }: { busy: boolean; lock: (busy: boolean) => void }) {
  const { t, error } = useUI();
  const [revision, reload] = useState(0);
  const [problem, fail] = useState<string>();
  const { data, failure } = useResource(load, revision);
  if (failure) return <p role="alert">{error(failure)}</p>;
  if (!data?.source) return null;
  if (data.source !== "database") return <p>{t(data.source === "environment" ? "oidcEnv" : "oidcLocal")}</p>;
  const values = data.settings ?? defaults;
  const labels = { issuer: "Issuer URL", clientId: "Client ID", scopes: "Scopes", groupsClaim: "Groups claim",
    allowedGroups: t("oidcGroups"), roleMap: t("oidcRoles") };
  return <section className="card">
    <h3>OpenID Connect</h3>
    <dl><dt>Callback</dt><dd>{data.callback}</dd></dl>
    {data.pending && <p className="notice" role="status">{t("oidcRestart")}</p>}
    <form method="post" className="oidc-setup" key={data.revision} onSubmit={async event => {
      event.preventDefault();
      if (busy) return;
      const form = event.currentTarget;
      const { clientSecret, clearSecret, ...settings } = Object.fromEntries(new FormData(form));
      (form.elements.namedItem("clientSecret") as HTMLInputElement).value = "";
      fail(undefined); lock(true);
      try {
        await request(path, { method: "POST", body: JSON.stringify({ revision: data.revision,
          settings, clientSecret, clearSecret: !!clearSecret }) }, true);
        reload(v => v + 1);
      } catch (e) { fail(error(e)); } finally { lock(false); }
    }}>
      <fieldset disabled={busy}>
        {(Object.keys(defaults) as (keyof typeof defaults)[]).map(name =>
          <label key={name}>{labels[name]}<input name={name} defaultValue={values[name]}
            type={name === "issuer" ? "url" : "text"} required={name !== "allowedGroups" && name !== "roleMap"} /></label>)}
        <p className="muted">{t("idp_noGroups")}</p>
        <label>Client secret<input name="clientSecret" type="password" autoComplete="new-password" disabled={!data.canEncrypt} /></label>
        <small>{t(data.canEncrypt ? "oidcKeep" : "oidcKey")}</small>
        {data.hasSecret && <label><input type="checkbox" name="clearSecret" />{t("oidcClear")}</label>}
        {problem && <p role="alert">{problem}</p>}
        <button className="btn primary" type="submit">{t("oidcSave")}</button>
      </fieldset>
    </form>
  </section>;
}
