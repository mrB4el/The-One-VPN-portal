import { useState } from "react";
import { Download, Eye, Rocket, RotateCcw } from "lucide-react";
import { readableAccent, accentWarnings, publishPayload, validate } from "../branding";
import { readPixels, pixelUrl, type Asset, type Pixels } from "../branding/assets";
import { ApiClientError, publishBranding } from "../api";
import { useUI } from "../ui";

// Export the same public config accepted by loadBrand, not runtime logo data or preferences.
export function BrandEditor() {
  const { brand, t } = useUI();
  return <Editor key={brand.revision ?? "offline"} brand={brand} t={t} />;
}

function Editor({ brand, t }: Pick<ReturnType<typeof useUI>, "brand" | "t">) {
  const [pixels, update] = useState<Pixels>(brand.pixels ?? {});
  const [assetError, warn] = useState(false);
  const [reading, loading] = useState(false);
  const [result, set] = useState<{
    warnings: ReturnType<typeof accentWarnings>;
    name: string;
    company: string;
    light: string;
    dark: string;
    notes: string[];
    logo?: string;
    publishable?: { json: string; settings: ReturnType<typeof publishPayload> };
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
    fail(false);
  }
  const disabled = busy || reading || !!notice;
  async function pick(asset: Asset, input: HTMLInputElement) {
    const file = input.files?.[0];
    if (!file || disabled) return;
    clear();
    warn(false);
    loading(true);
    try {
      const value = await readPixels(file, asset);
      update(old => ({ ...old, [asset]: value }));
    } catch { warn(true); }
    finally { input.value = ""; loading(false); }
  }
  function preview(form: HTMLFormElement) {
    if (disabled || assetError) return;
    clear();
    const fields = new FormData(form);
    const read = (k: string) => String(fields.get(k) ?? "").trim();
    const light = read("light"),
      dark = read("dark");
    const warnings = accentWarnings(light, dark);
    const readable = !warnings.light && !warnings.dark;
    // Keep unreadable colors in the sample only, not in the validated config.
    const custom = readable && (
      light !== (current?.light ?? "#006e61") ||
      dark !== (current?.dark ?? "#69ddc2"));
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
        warnings,
        publishable: readable ? { json, settings: publishPayload({ ...safe, pixels }, light, dark) } : undefined,
        logo: pixels.logoRgba ? pixelUrl(pixels.logoRgba, "logoRgba") : brand.fileLogo ?? (brand.pixels?.logoRgba ? undefined : brand.logo),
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
    if (!result?.publishable) return;
    const url = URL.createObjectURL(
      new Blob([result.publishable.json], { type: "application/json" }),
    );
    const a = document.createElement("a");
    a.download = "config.json";
    a.href = url;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  async function save(reset: boolean) {
    if (!result?.publishable || disabled || brand.revision === undefined) return;
    lock(true);
    failOp(undefined);
    ask(false);
    try {
      // CAS against the exact revision used to populate this editor, never a later GET.
      const next = await publishBranding(brand.revision, reset ? null : result.publishable.settings);
      if (next?.revision !== brand.revision + 1) throw Error();
      done(t(reset ? "c_restored" : "c_published", { revision: String(next.revision) }));
    } catch (e) {
      failOp(t(e instanceof ApiClientError && e.code === "CONFLICT" ? "c_conflict" : "c_publishFailed"));
    } finally { lock(false); }
  }
  return (
    <section className="card admin-panel studio">
      <p className="muted">{t("c_draft")}</p>
      {brand.revision === undefined && <p role="status">{t("c_noRevision")}</p>}
      <fieldset disabled={disabled}>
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
            aria-invalid={result?.warnings.light}
            aria-describedby={result?.warnings.light ? "light-contrast" : undefined}
            defaultValue={current?.light ?? "#006e61"}
          />
          {result?.warnings.light && <small id="light-contrast" role="alert" className="error-text">{t("c_lightContrast")}</small>}
        </label>
        <label>
          {t("c_colorNight")}
          <input
            type="color"
            name="dark"
            aria-invalid={result?.warnings.dark}
            aria-describedby={result?.warnings.dark ? "dark-contrast" : undefined}
            defaultValue={current?.dark ?? "#69ddc2"}
          />
          {result?.warnings.dark && <small id="dark-contrast" role="alert" className="error-text">{t("c_darkContrast")}</small>}
        </label>
        {result && !result.publishable && <button type="button" className="btn" disabled={disabled} onClick={e => {
          const form = e.currentTarget.form!;
          for (const mode of ["light", "dark"] as const) {
            const input = form.elements.namedItem(mode) as HTMLInputElement;
            if (result.warnings[mode]) input.value = readableAccent(input.value, mode);
          }
          preview(form);
        }}>{t("c_fixContrast")}</button>}
        <small>{t("c_themeHelp")}</small>
        {(["logoRgba", "iconRgba"] as const).map(asset => (
          <div className="brand-asset" key={asset}>
            <label>{t("c_" + asset)}
              <span className="btn asset-picker">
                {t(pixels[asset] ? "c_replacePng" : "c_pickPng")}
                <input type="file" accept="image/png" name={asset} onChange={e => void pick(asset, e.currentTarget)} />
              </span>
            </label>
            {pixels[asset] && <div className="toolbar">
              <img src={pixelUrl(pixels[asset], asset)} alt={t("c_" + asset)} width="40" height="40" />
              <button type="button" className="btn" onClick={() => {
                clear(); warn(false); update(old => ({...old, [asset]: undefined}));
              }}>{t("c_removeAsset")}</button>
            </div>}
          </div>
        ))}
        <small>{t("c_assetHint")}</small>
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
        <button className="btn primary" disabled={assetError}>
          <Eye size={16} />
          {t("c_preview")}
        </button>
      </form>
      </fieldset>
      {assetError && <p role="alert">{t("c_badAsset")} <button className="btn" onClick={() => warn(false)}>{t("cancel")}</button></p>}
      {invalid && <p role="alert">{t("c_invalid")}</p>}
      {result && (
        <>
          <output>
            {[result.light, result.dark].map((color, i) => (
              <span
                key={i}
                style={{ color, background: i ? "#142528" : "#f3f6f6" }}
              >
                {result.logo && <img src={result.logo} alt="" width="56" height="56" />}
                <strong>{result.name}</strong>
                {result.company}
                <br />
                {result.notes.filter(Boolean).join("\n")}
              </span>
            ))}
          </output>
          {result.publishable && <div className="toolbar">
          <button className="btn" onClick={download}>
            <Download size={16} />
            {t("c_save")}
          </button>
          <button className="btn primary" disabled={disabled || confirm || brand.revision === undefined} onClick={() => save(false)}>
            <Rocket size={16} />
            {t("c_publish")}
          </button>
          <button className="btn" disabled={disabled || confirm || brand.revision === undefined} onClick={() => ask(true)}>
            <RotateCcw size={16} />
            {t("c_resetFile")}
          </button>
          </div>}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {confirm && <div role="alertdialog" aria-label={t("c_resetConfirm")}>
        <p>{t("c_resetConfirm")}</p>
        <button className="btn" onClick={() => ask(false)}>{t("cancel")}</button>
        <button className="btn primary" onClick={() => save(true)}>{t("adm_confirm")}</button>
      </div>}
      {notice && <p role="status">{notice} <button className="btn" onClick={() => location.reload()}>{t("refresh")}</button></p>}
    </section>
  );
}