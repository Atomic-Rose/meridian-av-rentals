// User IDs are local identity metadata, not session tokens. Revoke all their sessions.
import pg from "pg";
const id = process.argv[2];
if (!id || !process.env.DATABASE_URL) throw new Error("Supply a local user ID and DATABASE_URL.");
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
try {
  await client.connect();
  const result = await client.query("DELETE FROM auth_sessions WHERE user_id = $1", [id]);
  console.log(`Revoked ${result.rowCount} sessions.`);
} catch {
  console.error("Session revocation failed; check database connectivity.");
  process.exitCode = 1;
} finally { await client.end(); }
