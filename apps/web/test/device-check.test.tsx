// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { DeviceCheck } from "../src/features/DeviceCheck";

vi.mock("../src/ui", () => ({ useUI: () => ({ t: (key: string) => key, error: () => "failed" }) }));
const request = vi.fn();
vi.mock("../src/api", () => ({ request: (...args: unknown[]) => request(...args) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const host = document.body.appendChild(document.createElement("div"));
let root = createRoot(host);
afterEach(() => { act(() => root.unmount()); root = createRoot(host); request.mockReset(); });
const press = () => act(async () => { host.querySelector("button")!.click(); });

it("asks the panel only on click and shows both observations", async () => {
  request.mockResolvedValue({ panel: "missing", member: "present" });
  await act(async () => root.render(<DeviceCheck deviceId={5} backendId={8} />));
  expect(request).not.toHaveBeenCalled();
  await press();
  expect(request).toHaveBeenCalledWith("/api/admin/panels/observe-device",
    { method: "POST", body: JSON.stringify({ deviceId: 5, backendId: 8 }) }, true);
  expect(host.textContent).toContain("chk_panel_missing");
  expect(host.textContent).toContain("chk_member_present");
});

it("hides the member line when not applicable and reports failures", async () => {
  request.mockResolvedValueOnce({ panel: "enabled", member: "not_applicable" });
  await act(async () => root.render(<DeviceCheck deviceId={5} backendId={8} />));
  await press();
  expect(host.textContent).not.toContain("chk_member");
  request.mockRejectedValueOnce(new Error("boom"));
  await press();
  expect(host.textContent).toContain("failed");
  expect(host.textContent).not.toContain("chk_panel_enabled");
});
