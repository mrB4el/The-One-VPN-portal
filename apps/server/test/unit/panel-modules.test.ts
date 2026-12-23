import { readFileSync } from "node:fs";
import { it, expect } from "vitest";
import { createPanelModules } from "../../src/providers/panels/modules.js";

it("runs login planners in registration order in the original transaction and propagates errors", async () => {
  const calls: string[] = [];
  const tx = {} as import("@prisma/client").Prisma.TransactionClient;
  const modules = createPanelModules(["one", "two", "three"].map(kind => ({kind,
    async planLogin(client, id) {
      expect(client).toBe(tx);
      expect(id).toBe(17);
      calls.push(kind);
      if (kind === "two") throw Error("rollback");
    },
  })));
  expect(typeof modules.planLogin).toBe("function");
  await expect(modules.planLogin(tx,17)).rejects.toThrow("rollback");
  expect(calls).toEqual(["one", "two"]);
});

it("refuses ambiguous module registration", () => {
  expect(() => createPanelModules([{kind:"one"},{kind:"one"}])).toThrow();
});

it.each(["src/routes/admin.ts", "src/services/session.ts", "src/providers/panels/modules.ts",
  "../web/src/features/PanelMonitor.tsx"])("keeps %s provider independent", file => {
  const source = readFileSync(new URL("../../" + file, import.meta.url), "utf8");
  expect(source.match(/3x-?ui|xui|swgpanel|remnawave/gi)).toBeNull();
});
