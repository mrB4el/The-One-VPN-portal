import { useCallback, useEffect, useRef, useState } from "react";
import { Copy, Laptop, QrCode } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { reveal, type Device } from "./portal";
import { useUI } from "../ui";

// A fresh component per device. An unmount, tab switch or timeout drops the bearer URL.
function Secret({ device, hide }: { device: Device; hide: () => void }) {
  const { t, error } = useUI();
  const [url, set] = useState("");
  const [failure, fail] = useState("");
  const [feedback, notify] = useState("");
  const request = useRef<Promise<string> | null>(null);
  useEffect(() => {
    let live = true;
    let download: string | undefined;
    request.current ??= reveal(device);
    request.current.then(
      (value) => {
        if (!live) return;
        if (device.format === "file") {
          download = URL.createObjectURL(new Blob([value], {type:"application/octet-stream"}));
          set(download);
        } else set(value);
      },
      (e) => {
        if (live) fail(error(e));
      },
    );
    const close = () => hide();
    const visibility = () => {
      if (document.hidden) close();
    };
    const timer = setTimeout(close, 60000);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", close);
    return () => {
      live = false;
      if (download) URL.revokeObjectURL(download);
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", close);
    };
  }, [device.id, device.format, hide, error]);
  return (
    <div className="secret">
      {failure ? (
        <p role="alert" className="error-text">
          {failure}
        </p>
      ) : !url ? (
        <p>{t("loading")}</p>
      ) : device.format === "file" ? (
        <div><p>{t("private")}</p>
          <a className="btn" href={url} download={`vpn-${device.id}.conf`}>{t("downloadConfig")}</a>
        </div>
      ) : (
        <>
          <QRCodeSVG
            value={url}
            size={256}
            level="L"
            marginSize={4}
            role="img"
            aria-label={t("qr")}
          />
          <div>
            <p>{t("private")}</p>
            <code>{url}</code>
            <button
              className="btn"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(url);
                  notify("copied");
                } catch {
                  notify("copyFail");
                }
              }}
            >
              <Copy size={16} />
              {t("copy")}
            </button>
            <span role="status">{feedback && t(feedback)}</span>
          </div>
        </>
      )}
    </div>
  );
}
export function Devices({
  devices,
  allowed,
}: {
  devices: Device[];
  allowed: boolean;
}) {
  const { t } = useUI();
  const [visible, show] = useState<number>();
  const hide = useCallback(() => show(undefined), []);
  return (
    <>
      {devices.length === 0 ? (
        <p className="muted">{t("none")}</p>
      ) : (
        devices.map((d) => (
          <div key={d.id}>
            <div className="device">
              <Laptop size={22} />
              <div>
                <strong>{d.title}</strong>
                <small>{d.protocol}</small>
              </div>
              {allowed && d.available ? (
                <button
                  className="btn"
                  onClick={() => show(visible === d.id ? undefined : d.id)}
                >
                  <QrCode size={17} />
                  {t(visible === d.id ? "hide" : d.format === "file" ? "showConfig" : "reveal")}
                </button>
              ) : (
                <span className="muted">{t("unavailable")}</span>
              )}
            </div>
            {allowed && d.available && visible === d.id && (
              <Secret key={`${d.protocol}:${d.format ?? "url"}`} device={d} hide={hide} />
            )}
          </div>
        ))
      )}
    </>
  );
}
