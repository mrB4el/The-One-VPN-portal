import { useState } from "react";
import { BookOpen, Monitor, Smartphone } from "lucide-react";
import { useUI } from "../ui";
const systems = ["Windows", "macOS", "Linux", "Android", "iOS"];
export function SetupGuide({ ready }: { ready: boolean }) {
  const { t, brand, lang } = useUI();
  const [os, select] = useState("Windows");
  const mobile = os === "Android" || os === "iOS";
  return (
    <section className="card setup">
      <h2>
        <BookOpen size={19} /> {t("c_guide")}
      </h2>
      <div className="platforms" role="group" aria-label={t("c_platform")}>
        {systems.map((name, i) => (
          <button
            className="btn"
            key={name}
            aria-pressed={name === os}
            onClick={() => select(name)}
          >
            {i < 3 ? <Monitor size={15} /> : <Smartphone size={15} />}
            {name}
          </button>
        ))}
      </div>
      {!ready && <p className="muted">{t("c_wait")}</p>}
      {brand.setupNotes?.[lang] && (
        <p className="setup-note">{brand.setupNotes[lang]}</p>
      )}
      <ol aria-live="polite">
        <li>{t("c_install", { os })}</li>
        <li>
          {mobile
            ? t("c_mobile")
            : t("c_desktop", { key: os === "macOS" ? "⌘ + V" : "Ctrl + V" })}
        </li>
        <li>{t("c_" + os)}</li>
      </ol>
      {brand.instructionsUrl && (
        <a href={brand.instructionsUrl} rel="noreferrer" target="_blank">
          {t("guide")} ↗
        </a>
      )}
    </section>
  );
}
