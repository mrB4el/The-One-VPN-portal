/**
 * Safe startup diagnostics for the API and the panel worker.
 *
 * Only fixed, allowlisted stage and reason tokens ever leave the process:
 * never the thrown value, its message, stack, code, `meta` or cause chain.
 * Classification inspects well-known error codes, but the emitted line is
 * always rebuilt from a constant template.
 */

export const STARTUP_STAGES = ["config", "database", "listen", "runtime", "unknown"] as const;
export type StartupStage = (typeof STARTUP_STAGES)[number];

export const STARTUP_REASONS = [
  "permission",
  "unreachable",
  "auth",
  "schema",
  "config",
  "listen",
  "unknown",
] as const;
export type StartupReason = (typeof STARTUP_REASONS)[number];

export interface StartupDiagnostic {
  stage: StartupStage;
  reason: StartupReason;
}

export type StartupTarget = "api" | "worker";

const STAGE_SET: ReadonlySet<string> = new Set(STARTUP_STAGES);
const REASON_SET: ReadonlySet<string> = new Set(STARTUP_REASONS);

// SQLSTATE / Prisma / driver codes that identify a failure class.
const PERMISSION_CODES: ReadonlySet<string> = new Set(["42501", "P1010"]);
const AUTH_CODES: ReadonlySet<string> = new Set(["P1000", "28P01", "28000"]);
const UNREACHABLE_CODES: ReadonlySet<string> = new Set([
  "P1001", "P1002", "P1008", "P1011", "P1017",
  "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH",
  "57P01", "57P03", "08000", "08006",
]);
const SCHEMA_CODES: ReadonlySet<string> = new Set([
  "P2021", "P2022", "P3005", "P3009", "42P01", "42703", "42883", "3F000",
]);
const CONFIG_CODES: ReadonlySet<string> = new Set(["P1003", "P1013"]);
const LISTEN_CODES: ReadonlySet<string> = new Set(["EADDRINUSE", "EACCES", "EADDRNOTAVAIL"]);

/** Ordered: the first matching class wins, so permissions beat every other signal. */
const CODE_CLASSES: ReadonlyArray<readonly [ReadonlySet<string>, StartupReason]> = [
  [PERMISSION_CODES, "permission"],
  [AUTH_CODES, "auth"],
  [UNREACHABLE_CODES, "unreachable"],
  [SCHEMA_CODES, "schema"],
  [CONFIG_CODES, "config"],
  [LISTEN_CODES, "listen"],
];

/**
 * Fallback for errors that carry no code at all: Prisma 6.19
 * PrismaClientInitializationError leaves `errorCode` undefined, so an
 * unreachable server, a rejected login or a missing database is only
 * recognisable by its fixed English text. Matched, never echoed.
 */
const MESSAGE_CLASSES: ReadonlyArray<readonly [RegExp, StartupReason]> = [
  [/permission denied|raw query failed\. code: `42501`|denied access on the database/, "permission"],
  [/authentication failed|provided database credentials/, "auth"],
  [
    /can'?t reach database server|cannot reach database server|timed out fetching a new connection|connection refused|closed the connection|econnrefused|etimedout/,
    "unreachable",
  ],
  [/does not exist in the current database/, "schema"],
  [/database .*does not exist|database does not exist/, "config"],
];

const MAX_CHAIN = 5;
const MAX_MESSAGE = 4096;

/** Reads a property defensively: hostile getters must never break diagnostics. */
function read(node: object, key: string): unknown {
  try {
    return (node as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function asCode(value: unknown): string | undefined {
  if (typeof value === "string" && value.length > 0 && value.length <= 64) return value.toUpperCase();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

/** Walks the error and a bounded `cause` chain, tolerating cycles and non-objects. */
function chain(error: unknown): object[] {
  const nodes: object[] = [];
  const seen = new Set<object>();
  let current: unknown = error;
  while (typeof current === "object" && current !== null && nodes.length < MAX_CHAIN && !seen.has(current)) {
    seen.add(current);
    nodes.push(current);
    current = read(current, "cause");
  }
  return nodes;
}

function codesOf(error: unknown): Set<string> {
  const codes = new Set<string>();
  const add = (value: unknown) => {
    const code = asCode(value);
    if (code) codes.add(code);
  };
  for (const node of chain(error)) {
    add(read(node, "code"));
    add(read(node, "errorCode"));
    add(read(node, "originalCode"));
    const meta = read(node, "meta");
    if (typeof meta === "object" && meta !== null) {
      add(read(meta, "code"));
      const adapter = read(meta, "driverAdapterError");
      if (typeof adapter === "object" && adapter !== null) {
        add(read(adapter, "code"));
        add(read(adapter, "originalCode"));
        const adapterCause = read(adapter, "cause");
        if (typeof adapterCause === "object" && adapterCause !== null) {
          add(read(adapterCause, "code"));
          add(read(adapterCause, "originalCode"));
        }
      }
    }
  }
  return codes;
}

function reasonFromCodes(codes: ReadonlySet<string>): StartupReason | undefined {
  for (const [classCodes, reason] of CODE_CLASSES) {
    for (const code of codes) if (classCodes.has(code)) return reason;
  }
  return undefined;
}

function reasonFromMessages(messages: readonly string[]): StartupReason | undefined {
  const haystack = messages.join("\n").toLowerCase();
  for (const [pattern, reason] of MESSAGE_CLASSES) if (pattern.test(haystack)) return reason;
  return undefined;
}

function messagesOf(error: unknown): string[] {
  const messages: string[] = [];
  for (const node of chain(error)) {
    const message = read(node, "message");
    if (typeof message === "string" && message.length > 0) messages.push(message.slice(0, MAX_MESSAGE));
  }
  return messages;
}

function fallbackReason(stage: StartupStage): StartupReason {
  if (stage === "config") return "config";
  if (stage === "listen") return "listen";
  return "unknown";
}

/**
 * Maps any thrown value plus the startup stage it happened in onto a fixed
 * { stage, reason } pair. Never inspects or returns anything echoable.
 */
export function diagnoseStartupError(error: unknown, stage: StartupStage): StartupDiagnostic {
  const safeStage: StartupStage = STAGE_SET.has(stage) ? stage : "unknown";
  const reason =
    reasonFromCodes(codesOf(error)) ?? reasonFromMessages(messagesOf(error)) ?? fallbackReason(safeStage);
  return { stage: safeStage, reason };
}

export function formatStartupDiagnostic(diagnostic: StartupDiagnostic): string {
  const stage = STAGE_SET.has(diagnostic?.stage) ? diagnostic.stage : "unknown";
  const reason = REASON_SET.has(diagnostic?.reason) ? diagnostic.reason : "unknown";
  return `stage=${stage} reason=${reason}`;
}

/** Single safe log line; the label is fixed per process kind. */
export function startupFailureLine(target: StartupTarget, diagnostic: StartupDiagnostic): string {
  const label = target === "worker" ? "XUI_WORKER_FAILED" : "Portal startup failed";
  return `${label} (${formatStartupDiagnostic(diagnostic)})`;
}

/**
 * Keeps a non-zero exit status already set by the run body (e.g. the worker's
 * status 2) and otherwise fails with 1, exactly like the previous handlers.
 */
export function startupExitCode(current?: number | string | null): number {
  const value = typeof current === "string" ? Number(current) : current;
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 1;
}

export interface StartupReporter {
  write(line: string): void;
  exit(code: number): void;
}

export function reportStartupFailure(
  target: StartupTarget,
  error: unknown,
  stage: StartupStage,
  io: StartupReporter,
  currentExitCode?: number | string | null,
): number {
  const line = startupFailureLine(target, diagnoseStartupError(error, stage));
  const code = startupExitCode(currentExitCode);
  io.write(line);
  io.exit(code);
  return code;
}
