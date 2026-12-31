// Accept identity metadata through stdin; no passwords, client secrets or tokens.
import path from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";

export async function provisionStaff(identities, connectionString = process.env.DATABASE_URL) {
  if (!connectionString || !Array.isArray(identities) || identities.length !== 2) throw new Error("Provide DATABASE_URL and exactly two staff identities.");
  const issuer = process.env.KEYCLOAK_ISSUER?.replace(/\/$/, "");
  if (!issuer || new URL(issuer).protocol !== "https:") throw new Error("Set KEYCLOAK_ISSUER to the HTTPS realm issuer.");
  for (const identity of identities) {
    if (!["id", "name", "email", "subject"].every((key) => typeof identity[key] === "string" && identity[key].trim()) ||
        identity.issuer !== issuer || !["coordinator", "warehouse"].includes(identity.role) || !identity.email.includes("@")) {
      throw new Error("Invalid identity metadata or issuer mismatch.");
    }
    if (Object.keys(identity).some((key) => !["id", "name", "email", "subject", "issuer", "role"].includes(key))) throw new Error("Unexpected identity field.");
  }
  if (new Set(identities.map((i) => i.role)).size !== 2 || new Set(identities.map((i) => i.subject)).size !== 2 || new Set(identities.map((i) => i.id)).size !== 2) throw new Error("Provide distinct coordinator and warehouse identities.");
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(1042)");
    for (const identity of identities) {
      const email = identity.email.toLowerCase();
      const { rows: users } = await client.query("SELECT * FROM app_users WHERE id = $1 OR lower(email) = $2 FOR UPDATE", [identity.id, email]);
      if (users.length && (users.length !== 1 || users[0].id !== identity.id || users[0].email !== email || users[0].role !== identity.role || users[0].company_id !== null)) {
        throw new Error("Existing user conflicts with provisioning metadata; no changes applied.");
      }
      const { rows: accounts } = await client.query("SELECT * FROM auth_accounts WHERE provider_id = 'keycloak' AND (account_id = $1 OR user_id = $2) FOR UPDATE", [identity.subject, identity.id]);
      if (accounts.length && (accounts.length !== 1 || accounts[0].account_id !== identity.subject || accounts[0].user_id !== identity.id || accounts[0].issuer !== issuer)) {
        throw new Error("Existing account binding conflicts; no changes applied.");
      }
      await client.query(
        `INSERT INTO app_users (id, name, email, role, company_id, email_verified)
         VALUES ($1, $2, $3, $4, NULL, false) ON CONFLICT (id) DO NOTHING`,
        [identity.id, identity.name, email, identity.role],
      );
      if (!accounts.length) await client.query(
        `INSERT INTO auth_accounts (id, user_id, account_id, provider_id, issuer)
         VALUES ($1, $2, $3, 'keycloak', $4)`, [randomUUID(), identity.id, identity.subject, issuer],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { await client.end(); }
}

if (import.meta.filename === path.resolve(process.argv[1] ?? "")) {
  try {
    let input = "";
    for await (const chunk of process.stdin) input += chunk;
    await provisionStaff(JSON.parse(input));
    console.log("Both staff identities provisioned; existing bindings preserved.");
  } catch {
    // Database errors can contain private metadata or connection strings.
    console.error("Staff provisioning failed. Check metadata, existing bindings, migration and database connectivity. No partial provisioning committed.");
    process.exitCode = 1;
  }
}
