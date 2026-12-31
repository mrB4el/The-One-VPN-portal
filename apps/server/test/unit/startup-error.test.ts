import { describe, it, expect, vi } from "vitest";
import {
  STARTUP_REASONS,
  STARTUP_STAGES,
  diagnoseStartupError,
  formatStartupDiagnostic,
  reportStartupFailure,
  startupExitCode,
  startupFailureLine,
  type StartupReason,
  type StartupStage,
} from "../../src/startup-error.js";

const SECRET = "SECRET_MARKER_s3cr3t_do_not_echo";

function prismaError(code: string, meta?: unknown, message = `Raw query failed: ${SECRET}`) {
  return Object.assign(new Error(message), { name: "PrismaClientKnownRequestError", code, meta });
}

function initError(errorCode: string, message = `Can't reach database server: ${SECRET}`) {
  return Object.assign(new Error(message), { name: "PrismaClientInitializationError", errorCode });
}

function wrapped(cause: unknown, message = `wrapper: ${SECRET}`) {
  return Object.assign(new Error(message, { cause }), { code: "EUNEXPECTED" });
}

const ALLOWED_LINE = /^(Portal startup failed|XUI_WORKER_FAILED) \(stage=(config|database|listen|runtime|unknown) reason=(permission|unreachable|auth|schema|config|listen|unknown)\)$/;

describe("startup-error allowlists", () => {
  it("exposes only fixed stages and reasons", () => {
    expect(STARTUP_STAGES).toEqual(["config", "database", "listen", "runtime", "unknown"]);
    expect(STARTUP_REASONS).toEqual([
      "permission",
      "unreachable",
      "auth",
      "schema",
      "config",
      "listen",
      "unknown",
    ]);
  });
});

describe("diagnoseStartupError — Prisma permissions", () => {
  it("classifies PostgreSQL 42501 carried in Prisma meta as permission", () => {
    const error = prismaError("P2010", { code: "42501", message: `ERROR: permission denied for table User ${SECRET}` });
    expect(diagnoseStartupError(error, "database")).toEqual({ stage: "database", reason: "permission" });
  });

  it("classifies numeric 42501 in meta and code as permission", () => {
    expect(diagnoseStartupError(prismaError("P2010", { code: 42501 }), "database").reason).toBe("permission");
    expect(diagnoseStartupError(prismaError("42501"), "database").reason).toBe("permission");
  });

  it("classifies 42501 nested in a driver adapter cause as permission", () => {
    const error = prismaError("P2010", {
      driverAdapterError: { name: "DriverAdapterError", cause: { originalCode: "42501", code: "42501" } },
    });
    expect(diagnoseStartupError(error, "database").reason).toBe("permission");
  });

  it("classifies Prisma P1010 access denial as permission", () => {
    expect(diagnoseStartupError(prismaError("P1010"), "database").reason).toBe("permission");
  });

  it("finds 42501 through a bounded cause chain", () => {
    expect(diagnoseStartupError(wrapped(wrapped(prismaError("P2010", { code: "42501" }))), "database").reason).toBe(
      "permission",
    );
  });
});

describe("diagnoseStartupError — connectivity, auth and schema", () => {
  it.each([
    ["P1001", "unreachable"],
    ["P1002", "unreachable"],
    ["P1008", "unreachable"],
    ["P1011", "unreachable"],
    ["P1017", "unreachable"],
    ["ECONNREFUSED", "unreachable"],
    ["ETIMEDOUT", "unreachable"],
    ["ECONNRESET", "unreachable"],
    ["ENOTFOUND", "unreachable"],
    ["EAI_AGAIN", "unreachable"],
    ["57P03", "unreachable"],
    ["P1000", "auth"],
    ["28P01", "auth"],
    ["28000", "auth"],
    ["P2021", "schema"],
    ["P2022", "schema"],
    ["P3005", "schema"],
    ["42P01", "schema"],
    ["42703", "schema"],
    ["P1003", "config"],
    ["P1013", "config"],
  ])("maps code %s to reason %s", (code, reason) => {
    const error = code.startsWith("P") ? initError(code) : prismaError(code);
    expect(diagnoseStartupError(error, "database").reason).toBe(reason as StartupReason);
  });

  it("detects codes case-insensitively and as numbers", () => {
    expect(diagnoseStartupError(prismaError("p2021"), "database").reason).toBe("schema");
    expect(diagnoseStartupError(prismaError("28p01"), "database").reason).toBe("auth");
  });

  it("prefers permission over every other signal", () => {
    const error = Object.assign(prismaError("P1001"), { meta: { code: "42501" } });
    expect(diagnoseStartupError(error, "database").reason).toBe("permission");
  });

  it("uses the cause chain for unreachable and auth failures", () => {
    expect(diagnoseStartupError(wrapped(initError("P1001")), "database").reason).toBe("unreachable");
    expect(diagnoseStartupError(wrapped(prismaError("28P01")), "config").reason).toBe("auth");
  });
});

describe("diagnoseStartupError — Prisma 6.19 initialization errors without a code", () => {
  // Observed shape: PrismaClientInitializationError with errorCode === undefined.
  function initMessage(message: string) {
    return Object.assign(new Error(`\nInvalid \`prisma.portalSetup.findUniqueOrThrow()\` invocation:\n\n\n${message}`), {
      name: "PrismaClientInitializationError",
      errorCode: undefined,
    });
  }

  it.each([
    [
      "Can't reach database server at `127.0.0.1:1`\n\nPlease make sure your database server is running at `127.0.0.1:1`.",
      "unreachable",
    ],
    [
      "Authentication failed against database server, the provided database credentials for `portal_probe` are not valid.",
      "auth",
    ],
    ["Database `missing_db` does not exist", "config"],
    ["User `portal` was denied access on the database `portal`", "permission"],
    ["ERROR: permission denied for table t_perm", "permission"],
    ["Timed out fetching a new connection from the connection pool.", "unreachable"],
    ["The table `public.PortalSetup` does not exist in the current database.", "schema"],
  ])("classifies %j as %s at database stage", (message, reason) => {
    expect(diagnoseStartupError(initMessage(message), "database")).toEqual({
      stage: "database",
      reason: reason as StartupReason,
    });
  });

  it("classifies Prisma raw-query permission text when meta is absent", () => {
    const error = Object.assign(
      new Error("Raw query failed. Code: `42501`. Message: `ERROR: permission denied for table t_perm`"),
      { name: "PrismaClientKnownRequestError", code: "P2010" },
    );
    expect(diagnoseStartupError(error, "database").reason).toBe("permission");
  });

  it("still falls back to the stage when no code or pattern matches", () => {
    expect(diagnoseStartupError(initMessage("Some entirely new Prisma failure"), "database").reason).toBe("unknown");
    expect(diagnoseStartupError(new Error("Invalid configuration: missing DATABASE_URL"), "config")).toEqual({
      stage: "config",
      reason: "config",
    });
  });

  it("finds init-error text through a cause chain too", () => {
    expect(diagnoseStartupError(wrapped(initMessage("Can't reach database server at `db:5432`")), "database").reason).toBe(
      "unreachable",
    );
  });
});

describe("diagnoseStartupError — stage fallbacks", () => {
  it("reports a config-stage failure as reason config", () => {
    expect(diagnoseStartupError(new Error(`Invalid configuration: ${SECRET}`), "config")).toEqual({
      stage: "config",
      reason: "config",
    });
  });

  it("reports Zod-shaped errors at config stage as config", () => {
    const zod = Object.assign(new Error(SECRET), { name: "ZodError", issues: [{ path: ["DATABASE_URL"] }] });
    expect(diagnoseStartupError(zod, "config")).toEqual({ stage: "config", reason: "config" });
  });

  it.each(["EADDRINUSE", "EACCES", "EADDRNOTAVAIL"])("reports listen code %s as reason listen", (code) => {
    const error = Object.assign(new Error(SECRET), { code });
    expect(diagnoseStartupError(error, "listen")).toEqual({ stage: "listen", reason: "listen" });
  });

  it("reports any unclassified listen-stage failure as reason listen", () => {
    expect(diagnoseStartupError(new Error(SECRET), "listen")).toEqual({ stage: "listen", reason: "listen" });
  });

  it("reports unclassified database and runtime failures as reason unknown", () => {
    expect(diagnoseStartupError(new Error(SECRET), "database")).toEqual({ stage: "database", reason: "unknown" });
    expect(diagnoseStartupError(new Error(SECRET), "runtime")).toEqual({ stage: "runtime", reason: "unknown" });
  });

  it("survives non-error throws, cyclic causes and throwing getters", () => {
    expect(diagnoseStartupError(undefined, "database")).toEqual({ stage: "database", reason: "unknown" });
    expect(diagnoseStartupError(null, "config")).toEqual({ stage: "config", reason: "config" });
    expect(diagnoseStartupError(SECRET, "listen")).toEqual({ stage: "listen", reason: "listen" });

    const cyclic: Record<string, unknown> = { code: "EUNKNOWN" };
    cyclic.cause = cyclic;
    expect(diagnoseStartupError(cyclic, "database").reason).toBe("unknown");

    const hostile = {
      get code(): string {
        throw new Error(SECRET);
      },
    };
    expect(diagnoseStartupError(hostile, "database")).toEqual({ stage: "database", reason: "unknown" });
  });
});

describe("formatting never echoes untrusted input", () => {
  it("formats only allowlisted stage and reason tokens", () => {
    expect(formatStartupDiagnostic({ stage: "database", reason: "permission" })).toBe(
      "stage=database reason=permission",
    );
  });

  it("coerces out-of-allowlist values to unknown instead of echoing them", () => {
    expect(
      formatStartupDiagnostic({ stage: SECRET as StartupStage, reason: SECRET as StartupReason }),
    ).toBe("stage=unknown reason=unknown");
  });

  it("produces one stable API line and one stable worker line", () => {
    expect(startupFailureLine("api", { stage: "database", reason: "permission" })).toBe(
      "Portal startup failed (stage=database reason=permission)",
    );
    expect(startupFailureLine("worker", { stage: "config", reason: "config" })).toBe(
      "XUI_WORKER_FAILED (stage=config reason=config)",
    );
  });

  it("never leaks message, stack, meta, cause or arbitrary properties", () => {
    const error = Object.assign(
      new Error(`boom ${SECRET}`, { cause: new Error(`cause ${SECRET}`) }),
      {
        code: SECRET,
        stack: `stack ${SECRET}`,
        meta: { code: "42501", message: `SQL ${SECRET}`, clientSecret: SECRET },
        clientSecret: SECRET,
        password: SECRET,
        subscriptionKeyHex: SECRET,
      },
    );
    error.stack = `Error: ${SECRET}\n    at secret ${SECRET}`;

    const line = startupFailureLine("api", diagnoseStartupError(error, "database"));
    expect(line).toBe("Portal startup failed (stage=database reason=permission)");
    expect(line).toMatch(ALLOWED_LINE);
    expect(line).not.toContain(SECRET);
    expect(line).not.toContain("42501");
    expect(line).not.toContain("SQL");
    expect(line).not.toMatch(/[\r\n]/);
  });

  it("keeps the original label without leaking for every stage and reason", () => {
    for (const stage of STARTUP_STAGES) {
      for (const reason of STARTUP_REASONS) {
        const line = startupFailureLine("worker", { stage, reason });
        expect(line).toMatch(ALLOWED_LINE);
      }
    }
  });
});

describe("startupExitCode preserves existing non-zero status", () => {
  it.each([
    [undefined, 1],
    [null, 1],
    [0, 1],
    [1, 1],
    [2, 2],
    ["3", 3],
    ["0", 1],
    [-1, 1],
    [1.5, 1],
    [Number.NaN, 1],
    ["not-a-code", 1],
  ])("maps %s to %s", (input, expected) => {
    expect(startupExitCode(input as number | string | null | undefined)).toBe(expected);
  });
});

describe("reportStartupFailure writes one safe line and preserves exit status", () => {
  const write = () => vi.fn<(line: string) => void>();
  const exit = () => vi.fn<(code: number) => void>();

  it("writes exactly one allowlisted line and exits 1 on a fresh API failure", () => {
    const w = write();
    const e = exit();
    const error = Object.assign(prismaError("P2010", { code: "42501", message: SECRET }), { stack: SECRET });

    const code = reportStartupFailure("api", error, "database", { write: w, exit: e });

    expect(code).toBe(1);
    expect(w).toHaveBeenCalledTimes(1);
    expect(w).toHaveBeenCalledWith("Portal startup failed (stage=database reason=permission)");
    expect(e).toHaveBeenCalledTimes(1);
    expect(e).toHaveBeenCalledWith(1);
    const line = w.mock.calls[0]?.[0] ?? "";
    expect(line).not.toContain(SECRET);
  });

  it("preserves a worker exit code already set by the run body", () => {
    const w = write();
    const e = exit();
    const code = reportStartupFailure("worker", new Error(SECRET), "runtime", { write: w, exit: e }, 2);
    expect(code).toBe(2);
    expect(w).toHaveBeenCalledWith("XUI_WORKER_FAILED (stage=runtime reason=unknown)");
    expect(e).toHaveBeenCalledTimes(1);
    expect(e).toHaveBeenCalledWith(2);
  });

  it("defaults worker failures without an existing status to 1", () => {
    const w = write();
    const e = exit();
    const code = reportStartupFailure("worker", initError("P1001"), "config", { write: w, exit: e }, undefined);
    expect(code).toBe(1);
    expect(w).toHaveBeenCalledWith("XUI_WORKER_FAILED (stage=config reason=unreachable)");
    expect(e).toHaveBeenCalledWith(1);
  });

  it("never throws even when the underlying failure is hostile", () => {
    const w = write();
    const e = exit();
    expect(() => reportStartupFailure("api", Symbol(SECRET), "config", { write: w, exit: e })).not.toThrow();
    expect(w).toHaveBeenCalledWith("Portal startup failed (stage=config reason=config)");
  });
});
