import pg from "pg";
import { directoryFromEnv } from "./lib/staff-directory.mjs";
import { checkStaffSessions } from "./lib/staff-session-check.mjs";

let pool;
try {
  const directory = directoryFromEnv();
  const issuer = process.env.KEYCLOAK_ISSUER?.replace(/\/$/, "");
  if (!directory || !issuer || new URL(issuer).protocol !== "https:" || !process.env.DATABASE_URL) throw new Error("configuration");
  pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 5000, statement_timeout: 15000 });
  pool.on("error", () => {
    console.error(JSON.stringify({ time: new Date().toISOString(), event: "staff_check_failed", reason: "database_connection_failed" }));
    process.exitCode = 1;
  });
  const result = await checkStaffSessions(pool, directory, issuer);
  if (result.failed) process.exitCode = 1;
} catch {
  console.error(JSON.stringify({ time: new Date().toISOString(), event: "staff_check_failed", reason: "configuration_or_database_failed" }));
  process.exitCode = 1;
} finally { await pool?.end(); }
