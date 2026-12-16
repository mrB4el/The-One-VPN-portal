import { it, expect, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { consumeFlow, storeFlow } from "../../src/auth/flow.js";

const cfg = {oidcIssuerUrl:"https://idp.test",oidcClientId:"portal",publicUrl:"https://portal.test"};
const flow = {state:"state",nonce:"nonce",codeVerifier:"verifier",redirectUri:"https://portal.test/auth/callback"};

it("stores only a digest of a fresh handle", async () => {
  const create = vi.fn();
  const db = {authFlow:{create}} as unknown as PrismaClient;
  const first = await storeFlow(db,cfg,flow);
  expect(await storeFlow(db,cfg,flow)).not.toBe(first);
  expect(create.mock.calls[0]![0].data.id).toMatch(/^[a-f0-9]{64}$/);
  expect(JSON.stringify(create.mock.calls)).not.toContain(first);
});
it.each([undefined,"invalid","a".repeat(44)])("ignores malformed handles %s before DB lookup", async raw => {
  expect(await consumeFlow({} as PrismaClient,cfg,raw)).toBeNull();
});
it.each([{clientId:"other"},{redirectUri:"https://other.test"}])("checks binding %j", async change => {
  const db = {$queryRaw:async () => [{...flow,issuer:cfg.oidcIssuerUrl,clientId:cfg.oidcClientId,
    expiresAt:new Date(Date.now()+60000),...change}]} as unknown as PrismaClient;
  expect(await consumeFlow(db,cfg,"x".repeat(43))).toBeNull();
});
