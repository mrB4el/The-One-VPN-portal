import { expect, it } from "vitest";
import { publicAddress, publicFetch, registration } from "../../src/providers/panels/3xui/profiles.js";
import { configurePanels } from "../../src/providers/panels/configuration.js";

it("rejects local, mapped, metadata and special network destinations", async () => {
  for (const ip of ["127.0.0.1", "192.168.0.10", "169.254.169.254", "168.63.129.16", "100.64.0.1",
    "10.0.0.1", "::1", "::ffff:127.0.0.1", "fd00::1", "fe80::1", "2001:db8::1"]) {
    expect(publicAddress(ip), ip).toBe(false);
  }
  expect(publicAddress("1.1.1.1")).toBe(true);
  expect(publicAddress("2606:4700:4700::1111")).toBe(true);
  await expect(publicFetch("https://127.0.0.1/")).rejects.toThrow("Invalid panel endpoint");
});

it("requires separate public HTTPS bases and rejects panel API paths", () => {
  const data = {id:"office",base:"https://panel.example.org/prefix",subBase:"https://sub.example.org/links",token:"test"};
  expect(registration.parse(data).subBase).toBe(data.subBase + "/");
  for (const path of ["/panel", "/panel/api/", "?token=value", "/../internal"]) {
    expect(registration.safeParse({...data, base:data.base+path}).success).toBe(false);
  }
  expect(registration.safeParse({...data,subBase:"http://sub.example.org/"}).success).toBe(false);
});

it("allows omitting subBase for later CSQTT-only LucX verification while keeping explicit bases strict", () => {
  const omitted = {id:"office",base:"https://panel.example.org/prefix",token:"test"};
  const parsed = registration.safeParse(omitted);
  expect(parsed.success).toBe(true);
  expect(parsed.success && parsed.data.subBase).toBeUndefined();
  for (const bad of ["", "https://sub.example.org/", "http://sub.example.org/", "https://user@sub.example.org/", "https://sub.example.org/?q=1"]) {
    expect(registration.safeParse({...omitted, subBase: bad}).success).toBe(false);
  }
  expect(registration.safeParse({...omitted, base:"https://panel.example.org/panel/"}).success).toBe(false);
});

it("requires explicit portal-only setup and a key without static profiles", () => {
  expect(configurePanels({},"a".repeat(64)).xuiPortal).toBe(false);
  expect(configurePanels({XUI_PORTAL_PROFILES:"true"}).xuiPortal).toBe(false);
  expect(configurePanels({XUI_PORTAL_PROFILES:"true"},"a".repeat(64)).xuiPortal).toBe(true);
});
