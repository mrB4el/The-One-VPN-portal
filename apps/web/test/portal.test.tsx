// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import App from "../src/App";

let root: ReturnType<typeof createRoot>;
const host = document.createElement("div");
const click = async (label: string) => {
  const button = [...host.querySelectorAll("button")].find(
    (b) =>
      b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
  );
  expect(button, label).toBeTruthy();
  await act(async () => button!.click());
};
let signedIn = true;
const calls: string[] = [];
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.spyOn(navigator, "language", "get").mockReturnValue("ru");
  calls.length = 0;
  localStorage.clear();
  signedIn = true;
  history.replaceState(null, "", "/#/me");
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push(url);
    if (url.endsWith("/api/providers"))
      return Response.json({ providers: [{ id: "work", name: "Work SSO" }] });
    if (!signedIn)
      return Response.json(
        { error: { code: "SESSION_REQUIRED" } },
        { status: 401 },
      );
    if (url.endsWith("/access"))
      return Response.json({
        allowed: true,
        status: "ACTIVE",
        matchedGroup: "team",
      });
    if (url.endsWith("/subscriptions"))
      return Response.json({
        devices: [
          { id: 2, title: "Laptop", protocol: "CSQTT", available: true },
        ],
      });
    if (url.endsWith("/reveal")) {
      expect(init.method).toBe("POST");
      expect(new Headers(init.headers).get("x-csrf-token")).toBe("test");
      return Response.json({ url: "https://test.invalid/private-link" });
    }
    if (url.endsWith("/identities"))
      return Response.json({
        identities: [{ id: "work", name: "Work SSO", linked: false }],
      });
    if (url.endsWith("/preview"))
      return Response.json({
        provider: "work",
        confirmation: "secret-proof",
        displayName: "Second User",
        suggested: false,
      });
    if (url.endsWith("/confirm")) return new Response(null, { status: 204 });
    return Response.json({
      user: { id: 123, displayName: "Tester", role: "USER", status: "ACTIVE" },
      csrfToken: "test",
    });
  });
  root = createRoot(host);
});
const render = () => act(async () => root.render(<App />));
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
it("switches language without a new login and offers colour mode", async () => {
  await render();
  await click("EN");
  expect(document.documentElement.lang).toBe("en");
  expect(host.textContent).toContain("Sign out");
  expect(calls.filter((s) => s.endsWith("/api/me"))).toHaveLength(1);
  expect(host.querySelector('[aria-label="Appearance"]')).toBeTruthy();
});
it("routes login only to registered providers", async () => {
  signedIn = false;
  await render();
  expect(
    host.querySelector('a[href$="/auth/login?provider=work"]')?.textContent,
  ).toContain("Work SSO");
});
it("does not fetch or persist a subscription before explicit disclosure; clears QR", async () => {
  await render();
  expect(calls.some((s) => s.endsWith("/reveal"))).toBe(false);
  await click("Показать QR и ссылку");
  expect(host.querySelector('svg[role="img"]')).toBeTruthy();
  expect(host.textContent).toContain("private-link");
  expect(JSON.stringify(localStorage)).not.toContain("private-link");
  await click("Скрыть");
  expect(host.textContent).not.toContain("private-link");
});
it("requires an explicit confirmation after the second proof", async () => {
  history.replaceState(null, "", "/#/confirm");
  await render();
  expect(host.textContent).toContain("Second User");
  expect(host.textContent).not.toContain("secret-proof");
  expect(calls.some((s) => s.endsWith("/confirm"))).toBe(false);
  await click("Подтвердить привязку");
  expect(calls.some((s) => s.endsWith("/confirm"))).toBe(true);
});
