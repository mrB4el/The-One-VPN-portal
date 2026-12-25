import { request } from "../api";
import { validDeviceLink } from "../providers/device-links";
export interface Provider {
  id: string;
  name: string;
}
export interface Identity extends Provider {
  linked: boolean;
}
export interface Preview {
  provider: string;
  confirmation: string;
  displayName?: string;
  email?: string;
}
export interface Device {
  id: number;
  title: string;
  protocol: string;
  available: boolean;
  format?: "file";
}
export interface Subscriptions {
  devices: Device[];
  lastSyncedAt: string | null;
}
export const providers = () =>
  request("/api/providers") as Promise<{ providers: Provider[] }>;
export const identities = () =>
  request("/api/me/identities") as Promise<{ identities: Identity[] }>;
export const preview = () =>
  request("/api/me/identities/preview") as Promise<Preview>;
export const subscriptions = () =>
  request("/api/me/subscriptions") as Promise<Subscriptions>;
export async function reveal({id, protocol, format}: Device) {
  const data = (await request(
    `/api/me/subscriptions/${id}/reveal`,
    { method: "POST" },
    true,
  )) as { url?: string; format?: string; content?: string };
  if (format === "file") {
    if (data.format !== "file" || typeof data.content !== "string" || !data.content ||
        new TextEncoder().encode(data.content).length > 65536) throw new Error();
    return data.content;
  }
  if (
    typeof data.url !== "string" ||
    !validDeviceLink(protocol, data.url) ||
    new TextEncoder().encode(data.url).length > 2048
  )
    throw new Error();
  return data.url;
}
export async function changeLink(
  provider: string,
  action: "link" | "unlink" | "confirm",
  confirmation?: string,
) {
  const data = await request(
    `/api/me/identities/${action}`,
    {
      method: "POST",
      body: JSON.stringify({ provider, browser: true, confirmation }),
    },
    true,
  );
  if (action === "confirm") {
    if (data !== null) throw new Error();
    return;
  }
  const url = new URL((data as { authorizationUrl: string }).authorizationUrl);
  if (
    url.username ||
    url.password ||
    !(
      url.protocol === "https:" ||
      (import.meta.env.DEV &&
        url.protocol === "http:" &&
        url.hostname === "127.0.0.1")
    )
  )
    throw new Error();
  window.location.assign(url.href);
}
