import { describe, it, expect } from "vitest";
import { encodeFlow, decodeFlow, type OidcFlow } from "../../src/auth/flow.js";

const FLOW: OidcFlow = {
  state: "state-abc",
  nonce: "nonce-xyz",
  codeVerifier: "verifier-123",
  authorizationUrl: "https://idp.example.test/authorize?probe=1",
  redirectUri: "http://localhost:8080/auth/callback",
  createdAt: 1_700_000_000_000,
};

describe("flow cookie encoding (short-lived HttpOnly cookie state)", () => {
  it("round-trips a flow", () => {
    expect(decodeFlow(encodeFlow(FLOW))).toEqual(FLOW);
  });

  it("rejects garbage that is not valid base64url-encoded JSON", () => {
    expect(decodeFlow("!!!not-base64url$$$")).toBeNull();
  });

  it("rejects valid base64url that is not JSON", () => {
    const raw = Buffer.from("plain text", "utf8").toString("base64url");
    expect(decodeFlow(raw)).toBeNull();
  });

  it("rejects JSON with a missing field", () => {
    const broken: Partial<OidcFlow> = { ...FLOW, codeVerifier: undefined };
    const raw = Buffer.from(JSON.stringify(broken), "utf8").toString("base64url");
    expect(decodeFlow(raw)).toBeNull();
  });

  it("rejects JSON with wrong field types", () => {
    const wrong = { ...FLOW, createdAt: "1700000000000" };
    const raw = Buffer.from(JSON.stringify(wrong), "utf8").toString("base64url");
    expect(decodeFlow(raw)).toBeNull();
  });
});