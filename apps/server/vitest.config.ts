import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    testTimeout: 30000,
    hookTimeout: 60000,
    globalSetup: ["test/global-setup.ts"],
    env: {
      // Tests run against the dev Postgres container; override via DATABASE_URL.
      DATABASE_URL:
        process.env.DATABASE_URL ??
        "postgresql://portal:***@127.0.0.1:5432/portal?schema=public",
    },
  },
});