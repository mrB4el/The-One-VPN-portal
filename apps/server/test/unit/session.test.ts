import { describe, it, expect } from "vitest";
import { csrfMatches } from "../../src/services/session.js";

describe("csrfMatches — constant-time, length-safe comparison", () => {
  it("matches equal tokens", () => {
    expect(csrfMatches("abc123", "abc123")).toBe(true);
  });

  it("rejects different tokens of equal length", () => {
    expect(csrfMatches("abc123", "abc124")).toBe(false);
  });

  it("rejects different lengths without throwing", () => {
    expect(csrfMatches("abc", "abcdef")).toBe(false);
    expect(csrfMatches("", "x")).toBe(false);
  });

  it("handles 64-char hex tokens (session csrf shape)", () => {
    const a = "0".repeat(64);
    expect(csrfMatches(a, a)).toBe(true);
    expect(csrfMatches(a, "1".repeat(64))).toBe(false);
  });
});