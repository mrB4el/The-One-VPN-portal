import { useState } from "react";
import { Download, Eye, Rocket, RotateCcw } from "lucide-react";
import { publishPayload, validate } from "../branding";
import { ApiClientError, getAdminBranding, publishBranding } from "../api";
import { useUI } from "../ui";

// Export the same public config accepted by loadBrand, not runtime logo data or preferences.
export function BrandEditor() {
  const { brand, t } = useUI();
  const [result, set] = useState<{
    json: string;
    name: string;
    company: string;
    light: string;
    dark: string;
    notes: string[];
  }>();
  const [invalid, fail] = useState(false);
  const [confirm, ask] = useState(false);
  const [busy, lock] = useState(false);
  const [error, failOp] = useState<string>();
  const [notice, done] = useState<string>();
  const current = brand.themes[brand.appearance.user.theme];
  function clear() {
    set(undefined);
    ask(false);
    failOp(undefined);
    done(undefined);
    fail(false);
  }
  function preview(form: HTMLFormElement) {
    clear();
    const fields = new FormData(form);
    const read = (k: string) => String(fields.get(k) ?? "").trim();
    const light = read("light"),
      dark = read("dark");
    const custom =
      light !== (current?.light ?? "#006e61") ||
      dark !== (current?.dark ?? "#69ddc2");
    // Never overwrite another area's palette when cloning the employee theme.
    let theme = "portal-user";
    for (let n = 1; Object.hasOwn(brand.themes, theme); n++) {
      if (brand.appearance.user.theme === theme &&
          brand.appearance.login.theme !== theme && brand.appearance.admin.theme !== theme) break;
      theme = `portal-user-${n}`;
    }
    const draft = {
      productName: read("productName"),
      organizationName: read("organizationName") || undefined,
      logo: brand.logoFile,
      locale: brand.locale,
      supportUrl: read("supportUrl") || undefined,
      instructionsUrl: read("instructionsUrl") || undefined,
      setupNotes: { ru: read("ru"), en: read("en") },
      themes: custom
        ? { ...brand.themes, [theme]: { ...current, light, dark } }
        : brand.themes,
      appearance: custom
        ? { ...brand.appearance, user: { ...brand.appearance.user, theme } }
        : brand.appearance,
    };
    try {
      const json = JSON.stringify(draft, null, 2);
      if (new TextEncoder().encode(json).length > 32768) throw Error();
      const safe = validate(JSON.parse(json));
      set({
        json,
        name: safe.productName,
        company: safe.organizationName,
        light,
        dark,
        notes: [read("ru"), read("en")],
      });
    } catch {
      fail(true);
    }
  }
  function download() {
    if (!result) return;
    const url = URL.createObjectURL(
      new Blob([result.json], { type: "application/json" }),
    );
    const a = document.createElement("a");
    a.download = "config.json";
    a.href = url;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  async function publish() {
    if (!result) return;
    lock(true);
    failOp(undefined);
    done(undefined);
    try {
      const { revision } = await getAdminBranding();
      const base = { ...brand, productName: result.name, organizationName: result.company,
        setupNotes: { ru: result.notes[0] ?? "", en: result.notes[1] ?? "" } };
      const settings = publishPayload(base, result.light, result.dark);
      const next = await publishBranding(revision, settings);
      done(t("c_published", { revision: String(next.revision) }));
      ask(false);
    } catch (e) {
      if (e instanceof ApiClientError && e.code === "CONFLICT") failOp(t("c_conflict"));
      else failOp(t("c_publishFailed"));
      ask(false);
    } finally {
      lock(false);
    }
  }
  async function reset() {
    lock(true);
    failOp(undefined);
    done(undefined);
    ask(false);
    try {
      const { revision } = await getAdminBranding();
      const next = await publishBranding(revision, null);
      done(t("c_reset", { revision: String(next.revision) }));
    } catch (e) {
      if (e instanceof ApiClientError && e.code === "CONFLICT") failOp(t("c_conflict"));
      else failOp(t("c_publishFailed"));
    } finally {
      lock(false);
    }
  }
  return (
    <section className="card admin-panel studio">
      <p className="muted">{t("c_draft")}</p>
      <form
        onChange={clear}
        onSubmit={(e) => {
          e.preventDefault();
          preview(e.currentTarget);
        }}
      >
        {(
          [
            ["productName", "product"],
            ["organizationName", "company"],
            ["supportUrl", "support"],
            ["instructionsUrl", "help"],
          ] as const
        ).map(([field, key]) => (
          <label key={field}>
            {t("c_" + key)}
            <input
              name={field}
              required={field === "productName"}
              maxLength={field.endsWith("Url") ? 512 : 64}
              defaultValue={brand[field]}
            />
          </label>
        ))}
        <label>
          {t("c_colorDay")}
          <input
            type="color"
            name="light"
            defaultValue={current?.light ?? "#006e61"}
          />
        </label>
        <label>
          {t("c_colorNight")}
          <input
            type="color"
            name="dark"
            defaultValue={current?.dark ?? "#69ddc2"}
          />
        </label>
        <small>{t("c_themeHelp")}</small>
        {(["ru", "en"] as const).map((l) => (
          <label key={l}>
            {t("c_note")} · {l.toUpperCase()}
            <textarea
              lang={l}
              rows={4}
              maxLength={600}
              name={l}
              defaultValue={brand.setupNotes?.[l]}
            />
          </label>
        ))}
        <button className="btn primary">
          <Eye size={16} />
          {t("c_preview")}
        </button>
      </form>
      {invalid && <p role="alert">{t("c_invalid")}</p>}
      {result && (
        <>
          <output>
            {[result.light, result.dark].map((color, i) => (
              <span
                key={i}
                style={{ color, background: i ? "#142528" : "#f3f6f6" }}
              >
                <strong>{result.name}</strong>
                {result.company}
                <br />
                {result.notes.filter(Boolean).join("\n")}
              </span>
            ))}
          </output>
          <button className="btn" onClick={download}>
            <Download size={16} />
            {t("c_save")}
          </button>
          <button className="btn primary" disabled={busy} onClick={publish}>
            <Rocket size={16} />
            {t("c_publish")}
          </button>
          <button className="btn" disabled={busy} onClick={reset}>
            <RotateCcw size={16} />
            {t("c_resetFile")}
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}