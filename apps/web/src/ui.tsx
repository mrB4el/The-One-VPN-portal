import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { version } from "../package.json";
import { LogOut, Sun, Moon, Monitor, Palette, ChevronDown } from "lucide-react";
import i18next from "i18next";
import { ApiClientError, type MeUser } from "./api";
import { applyBrand, defaultBrand, type Brand } from "./branding";
import errors from "./i18n/en/errors.json";

export type Lang = "ru" | "en";
type Mode = "system" | "light" | "dark";
type Area = "login" | "admin" | "user";
const files = import.meta.glob<Record<string, string>>("./i18n/*/*.json", {
  eager: true,
  import: "default",
});
function resources(lang: Lang) {
  const translation: Record<string, string> = {};
  for (const [path, data] of Object.entries(files))
    if (path.includes(`/${lang}/`)) Object.assign(translation, data);
  return { translation };
}
const i18n = i18next.createInstance();
void i18n.init({
  lng: "ru",
  fallbackLng: "en",
  initAsync: false,
  resources: { ru: resources("ru"), en: resources("en") },
  interpolation: { escapeValue: false },
});
export function strings(lang: Lang) {
  const t = (key: string, params: Record<string, unknown> = {}) =>
    String(i18n.t(key, { ...params, lng: lang, defaultValue: "—" }));
  const error = (e: unknown) => {
    const code =
      e instanceof ApiClientError && Object.hasOwn(errors, e.code)
        ? e.code
        : "INTERNAL";
    const ref =
      e instanceof ApiClientError &&
      /^[a-z0-9_-]{1,60}$/i.test(e.requestId || "")
        ? ` · ${e.requestId}`
        : "";
    return t(code) + ref;
  };
  const formatter = new Intl.DateTimeFormat(lang, {
    dateStyle: "medium",
    timeStyle: "long",
  });
  const date = (iso: string | null) =>
    iso && Number.isFinite(Date.parse(iso))
      ? formatter.format(new Date(iso))
      : "—";
  return { lang, t, error, date };
}
const UI = createContext({ ...strings("ru"), brand: defaultBrand });
export const useUI = () => useContext(UI);
function preference(key: string, fallback: string) {
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}
function browserLanguage(fallback: Lang): Lang {
  const language = navigator.language?.split("-")[0];
  return language === "ru" || language === "en" ? language : fallback;
}
export function Shell({
  brand,
  area,
  user,
  children,
  signOut,
}: {
  brand: Brand;
  area: Area;
  user?: MeUser;
  children: ReactNode;
  signOut: () => Promise<void>;
}) {
  const settings = brand.appearance[area];
  const prefix = user ? `portal:${user.id}:` : "";
  const [values, set] = useState<Record<string, string>>({});
  const read = (key: string, fallback: string) =>
    values[key] ?? (prefix ? preference(prefix + key, fallback) : fallback);
  const save = (key: string, value: string) => {
    set((prev) => ({ ...prev, [key]: value }));
    if (prefix)
      try {
        localStorage.setItem(prefix + key, value);
      } catch {
        /* session only */
      }
  };
  const lang: Lang =
    read("language", browserLanguage(brand.locale)) === "ru" ? "ru" : "en";
  const saved = read(area + ":mode", settings.defaultMode);
  const mode =
    settings.allowModeSelection &&
    (saved === "dark" || saved === "light" || saved === "system")
      ? saved
      : settings.defaultMode;
  const candidate = read(area + ":theme", settings.theme);
  const theme =
    settings.allowThemeSelection &&
    (candidate === "default" || Object.hasOwn(brand.themes, candidate))
      ? candidate
      : settings.theme;
  const value = useMemo(() => ({ ...strings(lang), brand }), [lang, brand]);
  const { t } = value;
  useLayoutEffect(
    () => applyBrand(brand, area, mode, theme),
    [brand, area, mode, theme],
  );
  useEffect(() => {
    document.documentElement.lang = lang;
    document.title = `${t(area === "admin" ? "adminArea" : area === "login" ? "signIn" : "account")} · ${brand.productName}`;
  }, [lang, t, area, brand]);
  const ModeIcon = mode === "light" ? Sun : mode === "dark" ? Moon : Monitor;
  const [leaving, setLeaving] = useState(false);
  return (
    <UI.Provider value={value}>
      <div className={"shell " + area}>
        <header className="mast">
          <div className="mast-inner">
            <a className="brand" href={user ? "#/me" : "#/login"}>
              {brand.logo ? (
                <img src={brand.logo} alt="" />
              ) : (
                <svg aria-hidden="true" viewBox="0 0 36 36">
                  <path
                    fill="currentColor"
                    d="M18 1 34 8v10c0 8-8 14-16 17C10 32 2 26 2 18V8z"
                  />
                  <path
                    fill="none"
                    stroke="var(--card)"
                    strokeWidth="4"
                    d="m10 17 9-7v16m-6-2h12"
                  />
                </svg>
              )}
              <span>{brand.productName}</span>
            </a>
            <nav className="tools">
              {user && ["ADMIN", "OPERATOR"].includes(user.role) && (
                <a
                  className="switch"
                  href={area === "admin" ? "#/me" : "#/admin"}
                >
                  {t(area === "admin" ? "account" : "adminArea")}
                </a>
              )}
              <button
                className="tool"
                title={t("language")}
                onClick={() => save("language", lang === "ru" ? "en" : "ru")}
              >
                {lang === "ru" ? "EN" : "RU"}
              </button>
              {settings.allowModeSelection && (
                <label className="tool">
                  <ModeIcon size={18} />
                  <ChevronDown size={12} />
                  <select
                    aria-label={t("appearance")}
                    value={mode}
                    onChange={(e) => save(area + ":mode", e.target.value)}
                  >
                    {["system", "light", "dark"].map((m) => (
                      <option key={m} value={m}>
                        {t(m)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {settings.allowThemeSelection && (
                <label className="tool">
                  <Palette size={18} />
                  <select
                    aria-label={t("theme")}
                    value={theme}
                    onChange={(e) => save(area + ":theme", e.target.value)}
                  >
                    {[
                      ...new Set(["default", ...Object.keys(brand.themes)]),
                    ].map((id) => (
                      <option key={id} value={id}>
                        {id === "default" ? t("baseTheme") : id}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {user && (
                <button
                  className="tool exit"
                  disabled={leaving}
                  aria-label={t("logout")}
                  onClick={async () => {
                    setLeaving(true);
                    try {
                      await signOut();
                    } finally {
                      setLeaving(false);
                    }
                  }}
                >
                  <LogOut size={17} />
                  <span>{t("logout")}</span>
                </button>
              )}
            </nav>
          </div>
        </header>
        {children}
        <footer>
          <span>v{version}</span>
          <span>{brand.organizationName || brand.productName}</span>
          <a href="https://github.com/mrB4el/The-One-VPN-portal" rel="noreferrer" target="_blank">
            GitHub
          </a>
          {brand.supportUrl && (
            <a href={brand.supportUrl} rel="noreferrer" target="_blank">
              {t("support")}
            </a>
          )}
        </footer>
      </div>
    </UI.Provider>
  );
}
