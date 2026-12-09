import path from "node:path";
import { defineConfig } from "vitest/config";

// Database tests run against a separate database so they never touch demo data.
const testDatabaseUrl = process.env.TEST_DATABASE_URL ?? "postgres://meridian:meridian@localhost:5432/meridian_test";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    env: { DATABASE_URL: testDatabaseUrl },
    globalSetup: ["tests/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
