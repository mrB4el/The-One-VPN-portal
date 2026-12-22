import { randomBytes } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { expect, it } from "vitest";
import pino from "pino";
import { buildApp } from "../../src/app.js";
import { adminIdentity, runtimeConfig, setupAdmin } from "../../src/services/setup.js";
import { createSession } from "../../src/services/session.js";
import { LOCAL_REVISION } from "../../src/config.js";
import { refreshPolicies } from "../../src/services/policy-refresh.js";
import { testDatabaseUrl } from "../database.js";

it("locks until initialized, preserves password and protects OIDC configuration", async () => {
  const env = { DATABASE_URL: testDatabaseUrl(process.env), PUBLIC_URL: "https://portal.invalid",
    SUBSCRIPTION_KEY_HEX: randomBytes(32).toString("hex") };
  const db = new PrismaClient({ datasourceUrl: env.DATABASE_URL });
  const reset = () => db.portalSetup.update({ where: { id: 1 },
    data: { passwordHash: null, settings: Prisma.DbNull, secret: null, revision: 0 } });
  await reset();
  const config = await runtimeConfig(db, env);
  const logger = pino({ level: "silent" });
  const app = await buildApp({ db, config, logger });
  const password = randomBytes(24).toString("hex");
  const login = (value: string, origin = env.PUBLIC_URL) => app.inject({ method: "POST", url: "/auth/local",
    headers: { origin }, payload: { username: "admin", password: value } });
  try {
    expect(await setupAdmin(db)).toBe(false);
    expect((await login(password)).statusCode).toBe(403);
    await setupAdmin(db, password);
    await setupAdmin(db, randomBytes(24).toString("hex"));
    expect(await db.user.count({ where: adminIdentity })).toBe(1);
    const mismatch = await login(password, "https://other.invalid");
    expect(mismatch.statusCode).toBe(403);
    expect(mismatch.json().error.code).toBe("LOGIN_ORIGIN_MISMATCH");
    expect((await login("wrong")).statusCode).toBe(403);
    const response = await login(password);
    expect(response.statusCode).toBe(200);
    const cookie = String(response.headers["set-cookie"]).split(";")[0]!;
    const me = await app.inject({ url: "/api/me", headers: { cookie } });
    expect(me.json().user.role).toBe("ADMIN");
    const url = "/api/admin/oidc";
    const headers = { cookie, "x-csrf-token": me.json().csrfToken };
    const clientSecret = randomBytes(32).toString("hex");
    const settings = { issuer: "https://idp.invalid", clientId: "portal", scopes: "openid",
      groupsClaim: "groups", allowedGroups: "staff", roleMap: "" };
    const post = { method: "POST" as const, url, headers, payload: { settings, revision: 0, clientSecret } };
    expect((await app.inject({ ...post, headers: { cookie } })).statusCode).toBe(403);
    expect((await app.inject(post)).statusCode).toBe(200);
    expect((await app.inject(post)).statusCode).toBe(409);
    const read = await app.inject({ url, headers });
    expect(read.json().pending).toBe(true);
    expect(read.body.includes(clientSecret)).toBe(false);
    const stored = JSON.stringify(await db.portalSetup.findFirst());
    expect(stored.includes(password) || stored.includes(clientSecret)).toBe(false);
    const active = await runtimeConfig(db, env);
    expect(active.oidcClientSecret === clientSecret).toBe(true);
    await refreshPolicies(db, active);
    const override = await runtimeConfig(db, { ...env, OIDC_ISSUER_URL: "https://other.invalid", OIDC_CLIENT_ID: "test" });
    expect(override.oidcClientSecret).toBe("");
    const other = await buildApp({ db, config: override, logger });
    try { expect((await other.inject(post)).statusCode).toBe(403); } finally { await other.close(); }
    expect((await app.inject({ ...post, payload: { settings: { ...settings, clientId: "other" }, revision: 1 } })).statusCode).toBe(200);
    expect((await runtimeConfig(db, env)).oidcClientSecret).toBe("");
    const nextPassword = randomBytes(24).toString("hex");
    const rotate = { method: "POST" as const, url: "/api/admin/password", headers,
      payload: { currentPassword: password, newPassword: nextPassword } };
    expect((await app.inject({ ...rotate, headers: {cookie} })).statusCode).toBe(403);
    expect((await app.inject({ ...rotate, payload: {...rotate.payload,currentPassword:"bad"} })).statusCode).toBe(403);
    const old = await db.portalSetup.findUniqueOrThrow({where:{id:1}});
    const user = await db.user.findFirstOrThrow({where:adminIdentity});
    expect((await app.inject(rotate)).statusCode).toBe(204);
    // An in-flight login already verified the former hash, but has not acquired the user lock yet.
    await expect(createSession(db,user.id,60,{verifiedHash:old.passwordHash!,revision:LOCAL_REVISION,
      created:false,matchedGroup:null})).rejects.toMatchObject({httpStatus:403});
    expect(await db.session.count({where:{userId:user.id}})).toBe(0);
    expect((await app.inject({url:"/api/me",headers})).statusCode).toBe(401);
    await setupAdmin(db,password);
    expect((await login(password)).statusCode).toBe(403);
    expect((await login(nextPassword)).statusCode).toBe(200);
  } finally {
    await app.close();
    await reset();
    await db.$disconnect();
  }
});
