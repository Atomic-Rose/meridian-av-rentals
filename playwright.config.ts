import { defineConfig } from "@playwright/test";

// End-to-end tests drive a running app (npm run build && npm start, or docker compose up).
// They reset the database in DATABASE_URL, so point them at a demo database only.
try {
  process.loadEnvFile(".env.local");
} catch {
  // No .env.local: rely on the environment.
}

export default defineConfig({
  testDir: "e2e",
  workers: 1, // Tests share one database and run in file order.
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? process.env.BETTER_AUTH_URL ?? "http://localhost:3000",
    // Set PW_CHANNEL=chrome to use an installed Chrome instead of `npx playwright install chromium`.
    channel: process.env.PW_CHANNEL || undefined,
    viewport: { width: 1340, height: 900 },
    trace: "retain-on-failure",
  },
});
