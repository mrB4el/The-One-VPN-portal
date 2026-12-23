// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createPanelUI, panelJobError } from "../src/providers/panels";
import { AdminPage } from "../src/pages/Admin";
import { strings } from "../src/ui";

const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("renders a reference panel editor, warning and error mapping without vendor branches", async () => {
  const ReferenceEditor = () => <p>Reference editor</p>;
  const registry = createPanelUI([{
    kind: "reference",
    Editor: ReferenceEditor,
    warning: "adm_panelWarning",
    errors: new Map([["REF_DENIED", "c_strictRefusal"]]),
  }]);
  await act(async () => root.render(<>
    <registry.Editors refresh={() => {}} />
    <registry.Warnings inventory={[{ kind: "other" }, { kind: "reference" }]} />
  </>));
  expect(host.textContent).toContain("Reference editor");
  expect(host.textContent).toContain(strings("ru").t("adm_panelWarning"));
  expect(registry.jobError("REF_DENIED")).toBe("c_strictRefusal");
  expect(registry.jobError("UNKNOWN_PROVIDER_CODE")).toBe("adm_error");
  expect(panelJobError("XUI_SUB_UNVERIFIED")).toBe("c_unverified");
  await act(async () => root.render(<registry.Warnings inventory={[{ kind: "other" }]} />));
  expect(host.textContent).not.toContain(strings("ru").t("adm_panelWarning"));
});

it("refuses duplicate and invalid web panel registrations", () => {
  expect(() => createPanelUI([{ kind: "reference" }, { kind: "reference" }])).toThrow();
  expect(() => createPanelUI([{ kind: "" }])).toThrow();
  expect(() => createPanelUI([{ kind: " reference " }])).toThrow();
});

it("maps assignment and recent job errors in user detail", async () => {
  const detail = {
    id: 71, issuer: "https://idp.example.test", subject: "subject-71",
    displayName: "Employee", email: "employee@example.test", role: "USER", status: "ACTIVE",
    adminBlocked: false, enabledByPolicy: false, disabledReason: null, lastSeenAt: null,
    groups: ["vpn-users"], devices: [],
    backendUsers: [{
      backendId: 8, externalResourceId: "client-71", desiredStatus: "ACTIVE", confirmedStatus: "ACTIVE",
      lastSyncedAt: "2026-12-23T12:00:00Z", lastError: "XUI_SUB_UNVERIFIED",
    }],
    recentJobs: [{
      id: 5, action: "resync", status: "FAILED", attempts: 5,
      createdAt: "2026-12-23T12:00:00Z", lastError: "UNKNOWN_PROVIDER_CODE",
    }],
  };
  const summary = {id: 71, displayName: "Employee", status: "ACTIVE", groups: ["vpn-users"], devices: [], recentJobs: [], backendUsers: []};
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/summary")) return Response.json({ total: 0, blocked: 0, pending: 0, failed: 0 });
    if (url.endsWith("/panels")) return Response.json({ panels: [] });
    if (url.includes("/audit")) return Response.json({ events: [] });
    if (url.includes("/jobs?limit=3")) return Response.json({ jobs: [] });
    if (url.endsWith("/71")) return Response.json(detail);
    if (url.includes("/users")) return Response.json({ users: [summary], total: 1 });
    return Response.json({});
  });
  await act(async () => root.render(<AdminPage onSignOut={async () => {}} />));
  await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent?.trim() === "Пользователи")!.click());
  await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent?.trim() === "Детали")!.click());
  const cells = [...host.querySelectorAll("td")].map(cell => cell.textContent);
  expect(cells).toContain(strings("ru").t("c_unverified"));
  expect(cells).toContain(strings("ru").t("adm_error"));
  expect(cells).not.toContain(strings("ru").t("adm_yes"));
});

it("shows a safe failure label instead of a boolean for unknown job errors", async () => {
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/summary")) return Response.json({ total: 0, blocked: 0, pending: 0, failed: 1 });
    if (url.endsWith("/panels")) return Response.json({ panels: [] });
    if (url.includes("/audit")) return Response.json({ events: [] });
    if (url.includes("/jobs?limit=3")) return Response.json({ jobs: [] });
    if (url.includes("/jobs")) return Response.json({ jobs: [{
      id: 5, userId: 7, backendId: 1, action: "resync", status: "FAILED", attempts: 5,
      maxAttempts: 5, createdAt: "2026-12-23T12:00:00Z", completedAt: "2026-12-23T12:01:00Z",
      availableAt: "2026-12-23T12:01:00Z", lastError: "UNKNOWN_PROVIDER_CODE", retryCandidate: false,
    }] });
    return Response.json({});
  });
  await act(async () => root.render(<AdminPage manage onSignOut={async () => {}} />));
  const jobs = [...host.querySelectorAll("button")].find(b => b.textContent?.trim() === "Задачи")!;
  await act(async () => jobs.click());
  expect(host.textContent).toContain(strings("ru").t("adm_error"));
  const cells = [...host.querySelectorAll("td")].map(cell => cell.textContent);
  expect(cells).toContain(strings("ru").t("adm_error"));
  expect(cells).not.toContain(strings("ru").t("adm_yes"));
});
