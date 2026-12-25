import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "apps/**/*.test.ts",
      "packages/**/*.test.ts",
      "ee/**/*.test.ts",
      "tests/**/*.test.ts",
    ],
    globalSetup: ["apps/server/test/global-setup.ts"],
    // Vitest's default takes every core but one, and the workers keep Postgres busy on top. Half leaves
    // room for Postgres and for another checkout's run. CI has the machine to itself.
    ...(process.env.CI ? {} : { maxWorkers: "50%" }),
  },
});
