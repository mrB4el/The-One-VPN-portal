// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { applyBrand, defaultBrand, loadBrand } from "../src/branding";
afterEach(() => vi.unstubAllGlobals());
const config = (value: unknown) =>
  vi.stubGlobal("fetch", async () => Response.json(value));
it("applies only the permitted palette and cleans up OS changes", async () => {
  config({
    productName: "Office",
    appearance: {
      user: { layout: "compact", theme: "blue", allowThemeSelection: false },
    },
    themes: { blue: { light: "#123456", dark: "#ffeecc", radius: 8 } },
  });
  const brand = await loadBrand();
  expect(brand.productName).toBe("Office");
  let notify = () => {};
  const media = {
    matches: false,
    addEventListener: vi.fn((_: string, fn: () => void) => (notify = fn)),
    removeEventListener: vi.fn(),
  };
  vi.stubGlobal("matchMedia", () => media);
  const dispose = applyBrand(brand, "user", "system", "ocean");
  const el = document.documentElement;
  expect(el.dataset.layout).toBe("compact");
  expect(el.style.getPropertyValue("--accent")).toBe("#123456");
  media.matches = true;
  notify();
  expect(el.dataset.mode).toBe("dark");
  expect(el.style.getPropertyValue("--accent")).toBe("#ffeecc");
  dispose();
  expect(media.removeEventListener).toHaveBeenCalled();
  expect(el.style.getPropertyValue("--accent")).toBe("");
});
it.each([
  { logo: "../unsafe.svg" },
  { supportUrl: "javascript:void(0)" },
  { themes: { bad: { light: "#ffffff", dark: "#000000" } } },
  { appearance: { login: { layout: "invisible" } } },
  { css: "*{display:none}" },
])("falls back atomically on invalid resources", async (bad) => {
  config({ productName: "Untrusted", ...bad });
  expect(await loadBrand()).toEqual(defaultBrand);
});
