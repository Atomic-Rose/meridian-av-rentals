import type { Db } from "@/db/pool";
import type { UnitCondition } from "@/rentals/rules";

/**
 * Units of a product that can be assigned for these dates, best choice first.
 * A unit qualifies if it is serviceable and no confirmed or picked-up rental holds it
 * on any overlapping day. Units sitting on the shelf come before units still out on
 * another rental, so pickups are less likely to be blocked.
 */
export async function findAssignableUnits(db: Db, productId: string, start: string, end: string): Promise<string[]> {
  const { rows } = await db.query<{ tag: string }>(
    `SELECT u.tag
     FROM units u
     WHERE u.product_id = $1
       AND u.condition = 'serviceable'
       AND NOT EXISTS (
             SELECT 1 FROM rental_assignments a
             WHERE a.unit_tag = u.tag
               AND a.holds_inventory
               AND a.period && daterange($2::date, $3::date, '[]'))
     ORDER BY EXISTS (SELECT 1 FROM unit_checkouts c WHERE c.unit_tag = u.tag), u.tag`,
    [productId, start, end],
  );
  return rows.map((row) => row.tag);
}

/**
 * Reserve a unit for a rental's dates. The period is copied from the rental row.
 * If another transaction already holds this unit for an overlapping day, PostgreSQL
 * raises an exclusion violation (23P01) from the no_overlapping_unit_bookings constraint.
 */
export async function insertAssignment(db: Db, rentalId: number, productId: string, unitTag: string): Promise<void> {
  await db.query(
    `INSERT INTO rental_assignments (rental_id, product_id, unit_tag, period)
     SELECT r.id, $2, $3, daterange(r.start_date, r.end_date, '[]')
     FROM rentals r WHERE r.id = $1`,
    [rentalId, productId, unitTag],
  );
}

export type HeldAssignment = { id: number; productId: string; unitTag: string };

/** Assignments currently reserving units for this rental, locked for the transaction. */
export async function lockHeldAssignments(db: Db, rentalId: number): Promise<HeldAssignment[]> {
  const { rows } = await db.query<HeldAssignment>(
    `SELECT id, product_id AS "productId", unit_tag AS "unitTag"
     FROM rental_assignments
     WHERE rental_id = $1 AND holds_inventory
     ORDER BY unit_tag
     FOR UPDATE`,
    [rentalId],
  );
  return rows;
}

export type LockedUnit = { tag: string; condition: UnitCondition; checkedOutOnRentalId: number | null };

/**
 * Lock unit rows so pickups, returns, and condition changes on the same unit happen one at a time.
 * Also reports whether another rental still has each unit checked out.
 */
export async function lockUnits(db: Db, unitTags: string[], forRentalId: number): Promise<LockedUnit[]> {
  const { rows } = await db.query<LockedUnit>(
    `SELECT u.tag, u.condition,
            (SELECT c.rental_id FROM unit_checkouts c
              WHERE c.unit_tag = u.tag AND c.rental_id <> $2) AS "checkedOutOnRentalId"
     FROM units u
     WHERE u.tag = ANY($1::text[])
     ORDER BY u.tag
     FOR UPDATE OF u`,
    [unitTags, forRentalId],
  );
  return rows;
}

export async function markAssignmentsPickedUp(db: Db, rentalId: number): Promise<void> {
  await db.query(
    `UPDATE rental_assignments SET verified_at = now(), picked_up_at = now()
     WHERE rental_id = $1 AND holds_inventory`,
    [rentalId],
  );
}

/** Check a unit back in: record its condition and release it for future bookings. */
export async function markAssignmentReturned(db: Db, assignmentId: number, condition: UnitCondition): Promise<void> {
  await db.query(
    `UPDATE rental_assignments
     SET returned_at = now(), return_condition = $2, holds_inventory = false
     WHERE id = $1`,
    [assignmentId, condition],
  );
}

export async function setUnitCondition(db: Db, unitTag: string, condition: UnitCondition): Promise<void> {
  await db.query(`UPDATE units SET condition = $2, updated_at = now() WHERE tag = $1`, [unitTag, condition]);
}

/** Swap out an assignment: it stops holding the unit and drops off the rental's current list. */
export async function markAssignmentReplaced(db: Db, assignmentId: number, staffId: string): Promise<void> {
  await db.query(
    `UPDATE rental_assignments SET holds_inventory = false, replaced_at = now(), replaced_by = $2 WHERE id = $1`,
    [assignmentId, staffId],
  );
}
