import pg from "pg";

/** Create the test database once if it doesn't exist. Each test file resets it with scripts/reset.mjs. */
export default async function setup() {
  const url = new URL(process.env.TEST_DATABASE_URL ?? "postgres://meridian:meridian@localhost:5432/meridian_test");
  const databaseName = url.pathname.slice(1);
  url.pathname = "/postgres";
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    const { rowCount } = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [databaseName]);
    if (!rowCount) await client.query(`CREATE DATABASE "${databaseName.replace(/"/g, "")}"`);
  } finally {
    await client.end();
  }
}
