import { useCallback, useState } from "react";
import {
  CircleCheck,
  Clock3,
  ShieldAlert,
  RefreshCw,
  Laptop,
} from "lucide-react";
import { SetupGuide } from "../features/SetupGuide";
import { getAccess, type MeUser } from "../api";
import { useUI } from "../ui";
import { Identities } from "../features/Identities";
import { DeviceSlots } from "../features/DeviceSlots";
import { Devices } from "../features/Devices";
import { subscriptions } from "../features/portal";
import { useResource } from "../features/useResource";

export function MePage({ user }: { user: MeUser }) {
  const { t, date, error } = useUI();
  const [revision, reload] = useState(0);
  const refresh = useCallback(() => reload((v) => v + 1), []);
  const { data: access, failure } = useResource(getAccess, revision);
  const { data: list, failure: missing } = useResource(subscriptions, revision);
  const active = access?.allowed === true && access.status === "ACTIVE";
  const pending = access?.allowed && access.status === "PROVISIONING";
  const ready = active
    ? (list?.devices?.filter((d) => d.available).length ?? 0)
    : 0;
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
  const progress = [
    { label: "step_access", done: access?.allowed === true },
    { label: "step_device", done: ready > 0 },
    { label: "step_connect", done: false },
  ];
  const nextAction = !access?.allowed
    ? "next_access"
    : ready > 0
      ? "next_connect"
      : "next_device";
  return (
    <main className="page personal">
      <div className="page-header">
        <h1>{t("account")}</h1>
        <button className="btn" onClick={refresh}>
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
                <dt>{t("c_ready")}</dt>
                <dd>{active && !list?.devices ? "—" : ready}</dd>
              </div>
              <div>
                <dt>{t("grant")}</dt>
                <dd>{access?.matchedGroup || "—"}</dd>
              </div>
              <div>
                <dt>{t("synced")}</dt>
                <dd>{date(list?.lastSyncedAt ?? null)}</dd>
              </div>
            </dl>
            <div className="flow-steps" aria-label={t("setupProgress")}>
              {progress.map((step, index) => (
                <div className={`flow-step ${step.done ? "done" : index === progress.findIndex((item) => !item.done) ? "current" : ""}`} key={step.label}>
                  <span aria-hidden="true">{step.done ? "✓" : index + 1}</span>
                  <strong>{t(step.label)}</strong>
                </div>
              ))}
            </div>
            <p className="next-action">
              <strong>{t("next")}</strong> {t(nextAction)}
            </p>
          </section>
          {user.role === "USER" && (active || pending) && (
            <DeviceSlots key={revision} onIssued={refresh} />
          )}
          <section className="card">
            <h2>
              <Laptop size={20} /> {t("devices")}
            </h2>
            {missing ? (
              <p className="error-text" role="alert">
                {error(missing)}
              </p>
            ) : list?.devices ? (
              <Devices devices={list.devices} allowed={active} />
            ) : (
              <p>{t("loading")}</p>
            )}
          </section>
          <SetupGuide ready={ready > 0} />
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
