import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    testTimeout: 30000,
    hookTimeout: 60000,
    globalSetup: ["test/global-setup.ts"],
    fileParallelism: false,
  },
});
