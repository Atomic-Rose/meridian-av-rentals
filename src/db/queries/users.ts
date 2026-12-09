import type { Db } from "@/db/pool";
import type { Actor } from "@/rentals/types";

export async function findActor(db: Db, userId: string): Promise<Actor | null> {
  const { rows } = await db.query<Actor>(
    `SELECT u.id, u.name, u.email, u.role, u.company_id AS "companyId", c.name AS "companyName"
     FROM app_users u
     LEFT JOIN companies c ON c.id = u.company_id
     WHERE u.id = $1`,
    [userId],
  );
  return rows[0] ?? null;
}
