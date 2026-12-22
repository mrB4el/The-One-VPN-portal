export type ErrorCode =
  | "INTERNAL"
  | "INVALID_REQUEST"
  | "FORBIDDEN"
  | "LOGIN_ORIGIN_MISMATCH"
  | "AUTH_FAILED"
  | "NO_VPN_GROUP"
  | "PROFILE_DISABLED"
  | "IDENTITY_INACTIVE"
  | "LOCALLY_BLOCKED"
  | "SESSION_REQUIRED"
  | "SESSION_EXPIRED"
  | "CSRF_FAILED"
  | "CONFLICT"
  | "NOT_FOUND"
  | "PAYLOAD_TOO_LARGE"
  | "RATE_LIMITED"
  | "BACKEND_UNAVAILABLE"
  | "BACKEND_UNSUPPORTED"
  | "USER_NOT_FOUND"
  | "NOT_IMPLEMENTED";

export class ApiError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly httpStatus: number = 500,
    public readonly retryable: boolean = false,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function normalizeHttpError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  const status = (err as { statusCode?: number } | null)?.statusCode;
  switch (status) {
    case 400: case 415: case 422:
      return new ApiError("INVALID_REQUEST", "Invalid request", status);
    case 409: return new ApiError("CONFLICT", "Request conflict", 409);
    case 413: return new ApiError("PAYLOAD_TOO_LARGE", "Payload too large", 413);
    case 429: return new ApiError("RATE_LIMITED", "Too many requests", 429, true);
    default: return new ApiError("INTERNAL", "Internal error", 500);
  }
}

export interface ErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    retryable: boolean;
    requestId: string;
  };
}

/**
 * Serialise any error into the stable machine-readable contract (§17).
 * Unknown errors never leak stack traces, SQL or backend details.
 */
export function toErrorBody(err: unknown, requestId: string): ErrorBody {
  if (err instanceof ApiError) {
    return {
      error: {
        code: err.code,
        message: err.message,
        retryable: err.retryable,
        requestId,
      },
    };
  }
  return {
    error: {
      code: "INTERNAL",
      message: "Internal error",
      retryable: false,
      requestId,
    },
  };
}