import { describe, it, expect } from "vitest";
import { ApiError, toErrorBody } from "../../src/errors.js";

describe("ApiError + toErrorBody — stable machine-readable contract (§17)", () => {
  it("carries code, http status and retryability", () => {
    const err = new ApiError("NO_VPN_GROUP", "VPN access is not granted", 403);
    expect(err.code).toBe("NO_VPN_GROUP");
    expect(err.httpStatus).toBe(403);
    expect(err.retryable).toBe(false);
    expect(err.name).toBe("ApiError");
    expect(err.message).toBe("VPN access is not granted");
  });

  it("serialises ApiError into the error body contract", () => {
    const body = toErrorBody(new ApiError("AUTH_FAILED", "State mismatch", 403), "req-1");
    expect(body.error.code).toBe("AUTH_FAILED");
    expect(body.error.message).toBe("State mismatch");
    expect(body.error.retryable).toBe(false);
    expect(body.error.requestId).toBe("req-1");
  });

  it("marks retryable errors as retryable", () => {
    const body = toErrorBody(
      new ApiError("BACKEND_UNAVAILABLE", "Backend down", 503, true),
      "req-2",
    );
    expect(body.error.code).toBe("BACKEND_UNAVAILABLE");
    expect(body.error.retryable).toBe(true);
  });

  it("never leaks unknown errors: generic INTERNAL without details", () => {
    const body = toErrorBody(
      new Error("connect ECONNREFUSED postgres://user:***@db:5432/portal"),
      "req-3",
    );
    expect(body.error.code).toBe("INTERNAL");
    expect(body.error.message).toBe("Internal error");
    expect(body.error.retryable).toBe(false);
    expect(JSON.stringify(body)).not.toMatch(/pass|secret|token|ECONNREFUSED|postgres/i);
  });
});