import { PrismaClient } from "@prisma/client";
import { buildApp } from "../dist/app.js";
import { loadConfig } from "../dist/config.js";
import pino from "pino";
import { randomUUID, randomBytes } from "node:crypto";
import fs from "node:fs";
if (
  process.env.NODE_ENV === "production" ||
  !/^postgresql:\/\/portal_test:[a-f0-9]{48}@127\.0\.0\.1:[1-9]\d{3,4}\/portal_test$/.test(
    process.env.LAB_DB ?? "",
  )
)
  throw Error("Use scripts/demo-wsl.sh with a disposable DB");
const base = "http://127.0.0.1:5188",
  issuer = "https://demo.invalid",
  guid = randomUUID();
const config = loadConfig({
  DATABASE_URL: process.env.LAB_DB,
  OIDC_ISSUER_URL: issuer,
  OIDC_CLIENT_ID: "sandbox",
  PUBLIC_URL: base,
  CORS_ORIGIN: base,
  POST_LOGIN_REDIRECT: "/#/me",
  VPN_ALLOWED_GROUPS: "employees",
  GROUP_ROLE_MAP: "admins:ADMIN",
  COOKIE_NAME: "portal_demo_5188",
  XUI_PROFILES: JSON.stringify([
    { id: "demo", base: issuer, guid, subBase: issuer + "/links/" },
  ]),
  XUI_DEMO_TOKEN: "test-only",
  XUI_DEMO_KEY: randomBytes(32).toString("hex"),
  SUBSCRIPTION_KEY_HEX: randomBytes(32).toString("hex"),
});
const db = new PrismaClient({ datasourceUrl: process.env.LAB_DB });
await db.backend.create({
  data: {
    kind: "3xui",
    enabled: true,
    name: "Тестовая панель",
    baseUrl: issuer,
    credentialsRef: "xui:demo",
    capabilitiesJson: {
      profile: "demo",
      guid,
      revision: randomUUID(),
      inboundId: 1,
      provider: "default",
      group: "employees",
      limit: 3,
    },
  },
});
const oidc = {
  async beginLogin() {
    const state = randomUUID(),
      authorizationUrl = "/choose?state=" + state;
    return {
      authorizationUrl,
      flow: {
        state,
        authorizationUrl,
        nonce: randomUUID(),
        codeVerifier: randomUUID(),
        redirectUri: base + "/auth/callback",
        createdAt: Date.now(),
      },
    };
  },
  async completeLogin(flow, { code, state }) {
    if (flow.state !== state || !["admin", "employee"].includes(code))
      throw Error();
    return {
      issuer,
      subject: code,
      displayName: code === "admin" ? "Администратор Демо" : "Сотрудник Демо",
      email: code + "@demo.invalid",
      groups: code === "admin" ? ["employees", "admins"] : ["employees"],
      groupsComplete: true,
      active: true,
    };
  },
};
const app = await buildApp({
  db,
  config,
  logger: pino({ level: "silent" }),
  oidc,
  xuiFetch: async (url) =>
    Response.json({
      success: true,
      obj: String(url).endsWith("status")
        ? { panelGuid: guid, panelVersion: "3.12.0" }
        : [{ id: 1, enable: true, protocol: "vless", port: 443 }],
    }),
});
app.addHook("onRequest", async (req, rep) => {
  if (req.headers.host !== "127.0.0.1:5188") return rep.code(403).send();
});
const html = (rep, s) =>
  rep
    .header(
      "content-security-policy",
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
    )
    .type("text/html; charset=utf-8")
    .send(s);
app.get("/favicon.ico", async (_req, rep) => rep.code(204).send());
app.get("/choose", async (req, rep) => {
  let state = req.query.state;
  if (!/^[a-f0-9-]{36}$/.test(state)) return rep.redirect("/auth/login");
  return html(
    rep,
    `<!doctype html><meta charset=utf-8><meta name="viewport" content="width=device-width, initial-scale=1"><title>Тестовый вход</title><body style="background:#101827;color:white;font:18px system-ui;max-width:560px;margin:12vh auto;padding:24px"><small>THE ONE VPN · LOCAL DEMO</small><h1>Выберите роль</h1><p>Тестовые учётные записи и имитация VPN-панели. Реальные ключи не создаются.</p>${["employee", "admin"].map((role, i) => `<a style="display:block;padding:18px;margin:15px 0;background:#b9f4dc;color:#152733;border-radius:12px;text-decoration:none" href="/auth/callback?state=${state}&code=${role}">${i ? "Администратор" : "Сотрудник"} →</a>`).join("")}</body>`,
  );
});
app.addHook("onSend", async (req, rep, payload) => {
  if (
    req.url.startsWith("/auth/callback?") &&
    req.query.code === "admin" &&
    rep.statusCode === 302
  )
    rep.header("location", "/#/admin");
  return payload;
});
const dir = "../web/dist/";
app.get("/branding/config.json", async () => ({
  productName: "The One VPN · DEMO",
  locale: "ru",
  organizationName: "Local demo",
  appearance: { login: { layout: "split" } },
}));
app.get("/", async (req, rep) =>
  html(rep, fs.readFileSync(dir + "index.html", "utf8")),
);
for (const file of fs.readdirSync(dir + "assets"))
  app.get("/assets/" + file, async (req, rep) =>
    rep
      .type(
        file.endsWith(".js")
          ? "application/javascript"
          : file.endsWith(".css")
            ? "text/css"
            : "font/woff2",
      )
      .send(fs.readFileSync(dir + "assets/" + file)),
  );
await app.listen({ host: "127.0.0.1", port: 5188 });
console.log("DEMO READY http://127.0.0.1:5188/auth/login");
async function stop() {
  await app.close();
  await db.$disconnect();
  process.exit(0);
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
setTimeout(stop, 4 * 3600 * 1000);
