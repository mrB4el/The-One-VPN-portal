import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { ApiClientError } from "../src/api";
import { strings } from "../src/ui";
import errors from "../src/i18n/en/errors.json";
const files = import.meta.glob<Record<string, string>>("../src/i18n/*/*.json", {
  eager: true,
  import: "default",
});
it("matches message keys and placeholders across locales", () => {
  function inventory(language: string) {
    const result: Record<string, string[]> = {};
    for (const [file, entries] of Object.entries(files))
      if (file.includes(`/${language}/`)) {
        for (const [key, value] of Object.entries(entries)) {
          expect(value.trim()).toBeTruthy();
          expect(result[key]).toBeUndefined();
          result[key] = [...value.matchAll(/{{(.*?)}}/g)]
            .map((m) => m[1])
            .sort();
        }
      }
    return result;
  }
  expect(inventory("ru")).toEqual(inventory("en"));
  const server = readFileSync(
    new URL("../../server/src/errors.ts", import.meta.url),
    "utf8",
  ).split(";")[0];
  expect(Object.keys(errors).sort()).toEqual(
    [...server.matchAll(/"([A-Z_]+)"/g)].map((m) => m[1]).sort(),
  );
});
it("localizes plurals and never echoes diagnostics", () => {
  const { error, t } = strings("ru");
  expect(t("count", { count: 22 })).toBe("22 устройства");
  expect(t("count", { count: 11 })).toBe("11 устройств");
  expect(
    error(new ApiClientError("UNKNOWN", "secret", 500, false, "req-17")),
  ).toBe(t("INTERNAL") + " · req-17");
  expect(error(new Error("secret"))).not.toContain("secret");
});
