import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as jose from "jose";
import http from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import pino from "pino";
import { createOidcService } from "../../src/auth/oidc.js";
import { loadConfig } from "../../src/config.js";
import type { OidcService } from "../../src/auth/flow.js";

const CLIENT_ID = "portal-client";
const KID = "test-key-1";

interface FakeIdp {
  srv: Server;
  issuerUrl: string;
  setNonce(nonce: string): void;
}

let idp: FakeIdp;
let currentNonce = "";

/**
 * A throwaway authorization server over plaintext HTTP.
 *
 * It only exists to exercise the OIDC client code path locally; every token
 * check (JWKS signature, iss, aud, exp, nonce) is still enforced by the
 * openid-client library inside completeLogin. The `code` parameter selects
 * the scenario; `setNonce` feeds the flow nonce into the signed ID token so
 * happy-path exchanges validate successfully.
 */
async function startFakeIdp(): Promise<FakeIdp> {
  const pair = await jose.generateKeyPair("ES256");
  const badPair = await jose.generateKeyPair("ES256");
  const jwk = await jose.exportJWK(pair.publicKey);
  jwk.kid = KID;

  let issuerUrl = "";

  function sign(claims: Record<string, unknown>, key: CryptoKey): Promise<string> {
    return new jose.SignJWT(claims)
      .setProtectedHeader({ alg: "ES256", kid: KID })
      .sign(key);
  }

  const srv = http.createServer((req, res) => {
    const pathname = (req.url ?? "/").split("?")[0];

    if (pathname === "/.well-known/openid-configuration") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          issuer: issuerUrl,
          authorization_endpoint: `${issuerUrl}/authorize`,
          token_endpoint: `${issuerUrl}/token`,
          jwks_uri: `${issuerUrl}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["ES256"],
          token_endpoint_auth_methods_supported: ["none"],
          grant_types_supported: ["authorization_code"],
          scopes_supported: ["openid", "profile", "email"],
        }),
      );
      return;
    }

    if (pathname === "/jwks") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ keys: [jwk] }));
      return;
    }

    if (pathname === "/token" && req.method === "POST") {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        void (async () => {
          const body = Buffer.concat(chunks).toString("utf8");
          const form = new URLSearchParams(body);
          const code = form.get("code") ?? "";
          const now = Math.floor(Date.now() / 1000);
          const claims: Record<string, unknown> = {
            iss: issuerUrl,
            aud: CLIENT_ID,
            iat: now,
            exp: now + 3600,
            sub: "sub-as-default",
            name: "AS Default User",
            email: "as@example.test",
            groups: ["vpn-users", "devs"],
            nonce: currentNonce,
          };

          let token: string;
          if (code === "allow") {
            token = await sign(claims, pair.privateKey);
          } else if (code === "nogroups") {
            token = await sign({ ...claims, groups: [] }, pair.privateKey);
          } else if (code === "missing") {
            token = await sign({ ...claims, groups: undefined }, pair.privateKey);
          } else if (code === "mixed") {
            token = await sign({ ...claims, groups: ["vpn-users", 42] }, pair.privateKey);
          } else if (code === "overage") {
            token = await sign({ ...claims, _claim_names: { groups: "src1" } }, pair.privateKey);
          } else if (code === "hasgroups") {
            token = await sign({ ...claims, hasgroups: true }, pair.privateKey);
          } else if (code === "wrongnonce") {
            token = await sign({ ...claims, nonce: "not-the-flow-nonce" }, pair.privateKey);
          } else if (code === "expired") {
            token = await sign(
              { ...claims, iat: now - 7200, exp: now - 3600 },
              pair.privateKey,
            );
          } else if (code === "badsig") {
            token = await sign(claims, badPair.privateKey);
          } else {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: "unsupported_code" }));
            return;
          }

          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              access_token: "fake-access-token",
              token_type: "Bearer",
              expires_in: 3600,
              id_token: token,
            }),
          );
        })().catch(() => {
          res.writeHead(500);
          res.end();
        });
      });
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address() as AddressInfo;
  issuerUrl = `http://127.0.0.1:${addr.port}`;

  return {
    srv,
    issuerUrl,
    setNonce(nonce: string) {
      currentNonce = nonce;
    },
  };
}

beforeAll(async () => {
  idp = await startFakeIdp();
});

afterAll(async () => {
  await new Promise<void>((resolve) => idp.srv.close(() => resolve()));
});

function makeService(): OidcService {
  const cfg = loadConfig({
    // Required by loadConfig but never used here (no DB in this suite).
    DATABASE_URL: "postgresql://***@127.0.0.1:5432/portal?schema=public",
    OIDC_ISSUER_URL: idp.issuerUrl,
    OIDC_CLIENT_ID: CLIENT_ID,
    OIDC_CLIENT_SECRET: "",
    OIDC_ALLOW_INSECURE: "true",
    PUBLIC_URL: "http://localhost:8080",
    LOG_LEVEL: "silent",
  });
  return createOidcService(cfg, pino({ level: "silent" }));
}

describe("oidc service (fake AS over plaintext HTTP)", () => {
  it("beginLogin builds an authorization URL with PKCE, state and nonce", async () => {
    const service = makeService();
    const { authorizationUrl, flow } = await service.beginLogin();
    const url = new URL(authorizationUrl);
    expect(`${url.origin}${url.pathname}`).toBe(`${idp.issuerUrl}/authorize`);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(url.searchParams.get("state")).toBe(flow.state);
    expect(url.searchParams.get("nonce")).toBe(flow.nonce);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toBe(flow.redirectUri);
    expect(url.searchParams.get("scope")).toContain("openid");
  });

  it("completeLogin validates tokens and normalises claims", async () => {
    const service = makeService();
    const { flow } = await service.beginLogin();
    idp.setNonce(flow.nonce);
    const claims = await service.completeLogin(flow, {
      code: "allow",
      state: flow.state,
    });
    expect(claims.issuer).toBe(idp.issuerUrl);
    expect(claims.subject).toBe("sub-as-default");
    expect(claims.displayName).toBe("AS Default User");
    expect(claims.email).toBe("as@example.test");
    expect(claims.groups).toEqual(["vpn-users", "devs"]);
    expect(claims.active).toBe(true);
  });

  it("treats an explicit empty list as complete", async () => {
    const service = makeService();
    const { flow } = await service.beginLogin();
    idp.setNonce(flow.nonce);
    const claims = await service.completeLogin(flow, {
      code: "nogroups",
      state: flow.state,
    });
    expect(claims.groups).toEqual([]);
    expect(claims.groupsComplete).toBe(true);
  });

  it.each(["missing", "mixed", "overage", "hasgroups"])("does not trust %s groups", async (code) => {
    const service = makeService();
    const { flow } = await service.beginLogin();
    idp.setNonce(flow.nonce);
    const claims = await service.completeLogin(flow, { code, state: flow.state });
    expect(claims.groupsComplete).toBe(false);
    expect(claims.groups).toEqual([]);
  });

  it("rejects a nonce mismatch", async () => {
    const service = makeService();
    const { flow } = await service.beginLogin();
    idp.setNonce(flow.nonce);
    await expect(
      service.completeLogin(flow, { code: "wrongnonce", state: flow.state }),
    ).rejects.toThrow();
  });

  it("rejects an expired ID token", async () => {
    const service = makeService();
    const { flow } = await service.beginLogin();
    idp.setNonce(flow.nonce);
    await expect(
      service.completeLogin(flow, { code: "expired", state: flow.state }),
    ).rejects.toThrow();
  });

  it("rejects a token signed by a key absent from JWKS", async () => {
    const service = makeService();
    const { flow } = await service.beginLogin();
    idp.setNonce(flow.nonce);
    await expect(
      service.completeLogin(flow, { code: "badsig", state: flow.state }),
    ).rejects.toThrow();
  });

  it("refuses plaintext-HTTP discovery when the opt-in is off (default HTTPS-only)", async () => {
    const cfg = loadConfig({
      DATABASE_URL: "postgresql://***@127.0.0.1:5432/portal?schema=public",
      OIDC_ISSUER_URL: idp.issuerUrl,
      OIDC_CLIENT_ID: CLIENT_ID,
      OIDC_CLIENT_SECRET: "",
      // OIDC_ALLOW_INSECURE intentionally absent.
      PUBLIC_URL: "http://localhost:8080",
      LOG_LEVEL: "silent",
    });
    const service = createOidcService(cfg, pino({ level: "silent" }));
    await expect(service.beginLogin()).rejects.toThrow(/https/i);
  });
});