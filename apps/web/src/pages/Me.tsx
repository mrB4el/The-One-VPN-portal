import { useState } from "react";
import {
  CircleCheck,
  Clock3,
  ShieldAlert,
  RefreshCw,
  ChevronDown,
} from "lucide-react";
import { getAccess, type MeUser } from "../api";
import { useUI } from "../ui";
import { Identities } from "../features/Identities";
import { XuiSlots } from "../features/XuiSlots";
import { Devices } from "../features/Devices";
import { subscriptions } from "../features/portal";
import { useResource } from "../features/useResource";

export function MePage({ user }: { user: MeUser }) {
  const { t, brand, date, error } = useUI();
  const [revision, reload] = useState(0);
  const { data: access, failure } = useResource(getAccess, revision);
  const { data: list, failure: missing } = useResource(subscriptions, revision);
  const active = access?.allowed === true && access.status === "ACTIVE";
  const pending = access?.allowed && access.status === "PROVISIONING";
  const StatusIcon = active ? CircleCheck : pending ? Clock3 : ShieldAlert;
  const headline =
    access &&
    [
      "ACTIVE",
      "BLOCKED",
      "DISABLED",
      "REVOKE_PENDING",
      "FAILED",
      "PROVISIONING",
    ].includes(access.status)
      ? !access.allowed && ["ACTIVE", "PROVISIONING"].includes(access.status)
        ? "status_DISABLED"
        : "status_" + access.status
      : "unknown";
  return (
    <main className="page personal">
      <div className="page-header">
        <h1>{t("account")}</h1>
        <button className="btn" onClick={() => reload((v) => v + 1)}>
          <RefreshCw size={16} />
          {t("refresh")}
        </button>
      </div>
      <div className="columns">
        <div className="stack">
          <section className="card access" aria-live="polite">
            <div className="access-top">
              <div>
                <p className="eyebrow">{t("vpn")}</p>
                <h2>
                  {failure ? t("unknown") : access ? t(headline) : t("loading")}
                </h2>
                {failure ? (
                  <p role="alert" className="error-text">
                    {error(failure)}
                  </p>
                ) : (
                  access && (
                    <p>
                      {!access.allowed
                        ? t(access.reason || "FORBIDDEN")
                        : pending
                          ? t("pendingText")
                          : active && list?.devices?.some((d) => d.available)
                            ? t("activeText")
                            : t("allowed")}
                    </p>
                  )
                )}
              </div>
              <div
                className={"signal " + (active ? "ok" : pending ? "wait" : "")}
              >
                <StatusIcon size={34} strokeWidth={1.7} />
              </div>
            </div>
            <dl className="facts">
              <div>
                <dt>{t("grant")}</dt>
                <dd>{access?.matchedGroup || "—"}</dd>
              </div>
              <div>
                <dt>{t("synced")}</dt>
                <dd>{date(list?.lastSyncedAt ?? null)}</dd>
              </div>
            </dl>
          </section>
          {user.role==="USER" && (active||pending) && <XuiSlots key={revision}/>}
          <section className="card">
            <h2>{t("devices")}</h2>
            {missing ? (
              <p className="error-text" role="alert">
                {error(missing)}
              </p>
            ) : list?.devices ? (
              <Devices devices={list.devices} allowed={active} />
            ) : (
              <p>{t("loading")}</p>
            )}
            <details>
              <summary>
                {t("how")}
                <ChevronDown size={17} />
              </summary>
              <ol>
                {["step1", "step2", "step3"].map((k) => (
                  <li key={k}>{t(k)}</li>
                ))}
              </ol>
              {brand.instructionsUrl && (
                <a
                  rel="noreferrer"
                  target="_blank"
                  href={brand.instructionsUrl}
                >
                  {t("guide")}
                </a>
              )}
            </details>
          </section>
        </div>
        <aside className="stack">
          <section className="card">
            <h2>{t("profile")}</h2>
            <div className="person">
              <b aria-hidden="true">
                {user.displayName.slice(0, 1).toUpperCase()}
              </b>
              <div>
                <strong>{user.displayName}</strong>
                <small>{user.email || t("noEmail")}</small>
              </div>
            </div>
            <dl>
              <dt>{t("checked")}</dt>
              <dd>{date(access?.lastSeenAt ?? null)}</dd>
            </dl>
          </section>
          {user.role === "USER" && <Identities key={revision} />}
        </aside>
      </div>
    </main>
  );
}
