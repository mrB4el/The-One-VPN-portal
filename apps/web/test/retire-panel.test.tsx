// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { RetirePanel } from "../src/features/RetirePanel";

vi.mock("../src/ui", () => ({ useUI: () => ({
  t: (key: string, v?: { count?: number }) => key + (v?.count === undefined ? "" : `:${v.count}`),
  error: () => "failed",
}) }));
const request = vi.fn();
vi.mock("../src/api", () => ({ request: (...args: unknown[]) => request(...args) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sent = (acceptUnverified: boolean) => ["/api/admin/xui/retire",
  { method: "POST", body: JSON.stringify({ id: 3, revision: "r", acceptUnverified }) }, true];

it("archives unverified keys only after a second explicit confirmation", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const done = vi.fn();
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
  request.mockResolvedValueOnce({ retired: false, unverified: 2 }).mockResolvedValueOnce({ retired: true, unverified: 2 });
  await act(async () => createRoot(host).render(<RetirePanel id={3} revision="r" name="Lab" onDone={done} />));
  const press = () => act(async () => { host.querySelector("button")!.click(); });
  await press();
  expect(request).not.toHaveBeenCalled();
  await press();
  expect(request).toHaveBeenLastCalledWith(...sent(false));
  expect(host.textContent).toContain("x_retireUnverified:2");
  expect(done).not.toHaveBeenCalled();
  await press();
  expect(request).toHaveBeenLastCalledWith(...sent(true));
  expect(done).toHaveBeenCalledTimes(1);
  confirm.mockRestore();
});
