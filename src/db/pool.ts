import { Pool, types, type PoolClient } from "pg";

// Return DATE columns as "YYYY-MM-DD" strings. Rental dates are calendar days,
// so converting them to JavaScript Date objects would only introduce time zones.
types.setTypeParser(types.builtins.DATE, (value) => value);

/** Anything that can run a query: the shared pool or a client inside a transaction. */
export type Db = Pick<PoolClient, "query">;

function createPool() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not set. Copy .env.example to .env.local or set it in the environment.");
  }
  return new Pool({ connectionString, max: Number(process.env.DATABASE_POOL_SIZE ?? 10) });
}

// Reuse one pool across hot reloads in development.
const globalForDb = globalThis as unknown as { meridianPool?: Pool };
export const pool = globalForDb.meridianPool ?? createPool();
if (process.env.NODE_ENV !== "production") globalForDb.meridianPool = pool;

/**
 * Run `work` inside one PostgreSQL transaction. Everything commits together,
 * or nothing does if `work` throws.
 */
export async function withTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/** PostgreSQL error codes this app handles on purpose. */
export const PG_ERRORS = {
  uniqueViolation: "23505",
  checkViolation: "23514",
  exclusionViolation: "23P01",
  deadlockDetected: "40P01",
} as const;

export function pgErrorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error ? String(error.code) : undefined;
}
