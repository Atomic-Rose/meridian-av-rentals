// Drops every table and rebuilds the demo database from the migrations and seed.
// Usage: npm run db:reset   (destroys all data in DATABASE_URL)
import path from "node:path";
import pg from "pg";
import { migrate } from "./migrate.mjs";
import { seed } from "./seed.mjs";

export async function reset(connectionString = process.env.DATABASE_URL, options = {}) {
  if (!connectionString) throw new Error("DATABASE_URL is not set.");
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  } finally {
    await client.end();
  }
  await migrate(connectionString, options);
  await seed(connectionString, options);
}

if (import.meta.filename === path.resolve(process.argv[1] ?? "")) {
  reset().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
