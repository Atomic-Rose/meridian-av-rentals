import type { Db } from "@/db/pool";
import type { RentalStatus } from "@/rentals/rules";
import type { Assignment, RentalDetail, RentalLine, RentalSummary } from "@/rentals/types";

// ---------- Reads for pages ----------

const SUMMARY_COLUMNS = `
  r.id, r.company_id AS "companyId", c.name AS "companyName",
  r.start_date AS "startDate", r.end_date AS "endDate", r.status,
  r.quoted_total_cents AS "quotedTotalCents",
  (SELECT string_agg(l.quantity || ' × ' || l.product_name, ', ' ORDER BY l.product_name)
     FROM rental_lines l WHERE l.rental_id = r.id) AS equipment,
  ARRAY(SELECT ra.unit_tag FROM rental_attention ra WHERE ra.rental_id = r.id ORDER BY ra.unit_tag) AS "attentionTags"`;

export async function listRentalsForCompany(db: Db, companyId: string): Promise<RentalSummary[]> {
  const { rows } = await db.query<RentalSummary>(
    `SELECT ${SUMMARY_COLUMNS}
     FROM rentals r JOIN companies c ON c.id = r.company_id
     WHERE r.company_id = $1
     ORDER BY r.id DESC`,
    [companyId],
  );
  return rows;
}

export async function listAllRentals(db: Db): Promise<RentalSummary[]> {
  const { rows } = await db.query<RentalSummary>(
    `SELECT ${SUMMARY_COLUMNS}
     FROM rentals r JOIN companies c ON c.id = r.company_id
     ORDER BY r.id DESC`,
  );
  return rows;
}

export async function getRentalDetail(db: Db, rentalId: number): Promise<RentalDetail | null> {
  const { rows } = await db.query<RentalSummary>(
    `SELECT ${SUMMARY_COLUMNS}
     FROM rentals r JOIN companies c ON c.id = r.company_id
     WHERE r.id = $1`,
    [rentalId],
  );
  const summary = rows[0];
  if (!summary) return null;
  const [lines, assignments] = await Promise.all([listLines(db, rentalId), listCurrentAssignments(db, rentalId)]);
  return { ...summary, lines, assignments };
}

export async function listLines(db: Db, rentalId: number): Promise<RentalLine[]> {
  const { rows } = await db.query<RentalLine>(
    `SELECT l.product_id AS "productId", l.product_name AS "productName", l.quantity,
            l.quoted_daily_rate_cents AS "quotedDailyRateCents",
            p.daily_rate_cents AS "catalogDailyRateCents"
     FROM rental_lines l JOIN products p ON p.id = l.product_id
     WHERE l.rental_id = $1
     ORDER BY p.sort_order`,
    [rentalId],
  );
  return rows;
}

/** Assignments still in effect (not swapped out), with each unit's condition and current custody. */
export async function listCurrentAssignments(db: Db, rentalId: number): Promise<Assignment[]> {
  const { rows } = await db.query<Assignment>(
    `SELECT a.id, a.product_id AS "productId", p.name AS "productName", a.unit_tag AS "unitTag",
            u.condition AS "unitCondition", a.holds_inventory AS "holdsInventory",
            a.verified_at AS "verifiedAt", a.picked_up_at AS "pickedUpAt", a.returned_at AS "returnedAt",
            a.return_condition AS "returnCondition",
            (SELECT c.rental_id FROM unit_checkouts c
              WHERE c.unit_tag = a.unit_tag AND c.rental_id <> a.rental_id) AS "checkedOutOnRentalId"
     FROM rental_assignments a
     JOIN units u ON u.tag = a.unit_tag
     JOIN products p ON p.id = a.product_id
     WHERE a.rental_id = $1 AND a.replaced_at IS NULL
     ORDER BY p.sort_order, a.unit_tag`,
    [rentalId],
  );
  return rows;
}

// ---------- Writes and locks used by the workflow ----------

export type LockedRental = {
  id: number;
  companyId: string;
  status: RentalStatus;
  startDate: string;
  endDate: string;
};

/** Read a rental and lock its row until the transaction ends, so status checks can't race. */
export async function lockRental(db: Db, rentalId: number): Promise<LockedRental | null> {
  const { rows } = await db.query<LockedRental>(
    `SELECT id, company_id AS "companyId", status, start_date AS "startDate", end_date AS "endDate"
     FROM rentals WHERE id = $1
     FOR UPDATE`,
    [rentalId],
  );
  return rows[0] ?? null;
}

export async function insertRental(
  db: Db,
  rental: { companyId: string; requestedBy: string; start: string; end: string },
): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO rentals (company_id, requested_by, start_date, end_date)
     VALUES ($1, $2, $3, $4)
     RETURNING id`,
    [rental.companyId, rental.requestedBy, rental.start, rental.end],
  );
  return rows[0].id;
}

/** Copies the product name so the request reads the same even if the catalog changes. */
export async function insertLine(db: Db, rentalId: number, productId: string, quantity: number): Promise<void> {
  await db.query(
    `INSERT INTO rental_lines (rental_id, product_id, product_name, quantity)
     SELECT $1, p.id, p.name, $3 FROM products p WHERE p.id = $2`,
    [rentalId, productId, quantity],
  );
}

export async function setQuotedRate(db: Db, rentalId: number, productId: string, rateCents: number): Promise<void> {
  await db.query(
    `UPDATE rental_lines SET quoted_daily_rate_cents = $3 WHERE rental_id = $1 AND product_id = $2`,
    [rentalId, productId, rateCents],
  );
}

export async function markQuoted(db: Db, rentalId: number, totalCents: number, staffId: string): Promise<void> {
  await db.query(
    `UPDATE rentals SET status = 'quoted', quoted_total_cents = $2, quoted_at = now(), quoted_by = $3
     WHERE id = $1`,
    [rentalId, totalCents, staffId],
  );
}

export async function markDecided(db: Db, rentalId: number, status: "confirmed" | "declined"): Promise<void> {
  await db.query(`UPDATE rentals SET status = $2, decided_at = now() WHERE id = $1`, [rentalId, status]);
}

export async function markPickedUp(db: Db, rentalId: number, staffId: string): Promise<void> {
  await db.query(
    `UPDATE rentals SET status = 'picked_up', picked_up_at = now(), picked_up_by = $2 WHERE id = $1`,
    [rentalId, staffId],
  );
}

export async function markReturned(db: Db, rentalId: number, staffId: string): Promise<void> {
  await db.query(
    `UPDATE rentals SET status = 'returned', returned_at = now(), returned_by = $2 WHERE id = $1`,
    [rentalId, staffId],
  );
}

/** Confirmed rentals that now hold one of these (maintenance) units. */
export async function rentalsNeedingAttention(db: Db, unitTags: string[]): Promise<{ rentalId: number; unitTag: string }[]> {
  const { rows } = await db.query<{ rentalId: number; unitTag: string }>(
    `SELECT rental_id AS "rentalId", unit_tag AS "unitTag"
     FROM rental_attention WHERE unit_tag = ANY($1::text[])
     ORDER BY rental_id`,
    [unitTags],
  );
  return rows;
}
