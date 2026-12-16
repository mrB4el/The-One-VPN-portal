import pino from "pino";
import type { Logger } from "pino";

/**
 * Anything that looks like a secret gets censored in logs.
 * Subscription URLs, tokens, passwords, backend credentials — never on disk.
 */
const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  "*.authorization",
  "*.cookie",
  "*.subscriptionUrl",
  "*.subscription_url",
  "*.subscriptionCiphertext",
  "*.clientSecret",
  "*.client_secret",
  "*.password",
  "*.secret",
  "*.token",
  "*.accessToken",
  "*.access_token",
  "*.privateKey",
];

export function createLogger(level: string = "info"): Logger {
  return pino({
    level,
    redact: { paths: REDACT_PATHS, censor: "[redacted]" },
    formatters: {
      level: (label) => ({ level: label }),
    },
  });
}