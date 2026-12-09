import type { Db } from "@/db/pool";
import type { Product } from "@/rentals/types";

export async function listProducts(db: Db): Promise<Product[]> {
  const { rows } = await db.query<Product>(
    `SELECT id, name, category, spec, daily_rate_cents AS "dailyRateCents", image_path AS "imagePath"
     FROM products
     ORDER BY sort_order`,
  );
  return rows;
}

/**
 * How many units of each product could still be assigned for these dates:
 * serviceable, and not held by a confirmed or picked-up rental with overlapping days.
 * Requests and open quotes do not hold units.
 */
export async function availableCounts(db: Db, start: string, end: string): Promise<Record<string, number>> {
  const { rows } = await db.query<{ productId: string; available: number }>(
    `SELECT p.id AS "productId", count(u.tag)::int AS available
     FROM products p
     LEFT JOIN units u
       ON u.product_id = p.id
      AND u.condition = 'serviceable'
      AND NOT EXISTS (
            SELECT 1 FROM rental_assignments a
            WHERE a.unit_tag = u.tag
              AND a.holds_inventory
              AND a.period && daterange($1::date, $2::date, '[]'))
     GROUP BY p.id`,
    [start, end],
  );
  return Object.fromEntries(rows.map((row) => [row.productId, row.available]));
}
