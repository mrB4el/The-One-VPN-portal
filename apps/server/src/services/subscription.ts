import { ApiError } from "../errors.js";
import { createDecipheriv } from "node:crypto";

// Never reinterpret legacy ciphertext as a URL or contact a panel here.
export function decryptSubscription(key: string, value: string, aad: string): string {
  try {
    if (
      value.length > 4096 ||
      !value.startsWith(aad.startsWith("vpn:v2:") ? "v2." : "v1.") ||
      !/^v[12]\.[\w-]{16}\.[\w-]+\.[\w-]{22}$/.test(value)
    )
      throw new Error();
    const [, iv, data, tag] = value.split(".");
    const cipher = createDecipheriv(
      "aes-256-gcm",
      Buffer.from(key, "hex"),
      Buffer.from(iv!, "base64url"),
      { authTagLength: 16 },
    );
    cipher.setAAD(Buffer.from(aad));
    cipher.setAuthTag(Buffer.from(tag!, "base64url"));
    const raw = Buffer.concat([
      cipher.update(Buffer.from(data!, "base64url")),
      cipher.final(),
    ]);
    const url = raw.toString("utf8");
    if (raw.length > 2048 || !/^https:\/\/[^\s]+$/.test(url)) throw new Error();
    const parsed = new URL(url);
    if (parsed.username || parsed.password) throw new Error();
    return url;
  } catch {
    throw new ApiError("BACKEND_UNAVAILABLE", "Subscription unavailable", 503);
  }
}
