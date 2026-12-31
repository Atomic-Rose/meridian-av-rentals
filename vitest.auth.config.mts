import path from "node:path";
import { defineConfig } from "vitest/config";

// Auth policy and request-boundary tests do not need PostgreSQL or a live IdP.
export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: { include: ["tests/staff-auth.test.ts", "tests/staff-access.test.ts", "tests/staff-directory*.test.ts", "tests/rules.test.ts"], environment: "node" },
});
