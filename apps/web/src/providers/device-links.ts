// Display only: these values are QR payloads and copyable text, not navigation targets.
export function validDeviceLink(protocol: string, value: string) {
  if (/^https:\/\/[^\s]+$/.test(value)) return true;
  return protocol === "CSQTT" && /^csqtt:\/\/[A-Za-z0-9_-]{32,2039}$/.test(value);
}