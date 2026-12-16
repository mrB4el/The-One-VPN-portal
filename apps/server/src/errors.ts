export type ErrorCode =
  | "INTERNAL"
  | "INVALID_REQUEST"
  | "FORBIDDEN"
  | "AUTH_FAILED"
  | "NO_VPN_GROUP"
  | "IDENTITY_INACTIVE"
  | "LOCALLY_BLOCKED"
  | "SESSION_REQUIRED"
  | "SESSION_EXPIRED"
  | "CSRF_FAILED"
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