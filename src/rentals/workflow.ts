// The rental workflow. Each exported function is one use case, run inside a single
// PostgreSQL transaction. They enforce who may act (role and company), which status the
// rental must be in, and what inventory allows. Server actions call these after reading
// the session; tests call them directly.
import { pgErrorCode, PG_ERRORS, withTransaction, type Db } from "@/db/pool";
import { availableCounts } from "@/db/queries/catalog";
import * as inventory from "@/db/queries/inventory";
import * as rentals from "@/db/queries/rentals";
import { formatCents, formatRange } from "@/lib/format";
import {
  CONDITION_LABELS,
  STATUS_LABELS,
  describeShortages,
  isValidRange,
  pickupBlockers,
  planAssignments,
  quoteTotalCents,
  rentalDays,
  type RentalStatus,
  type Role,
  type UnitCondition,
} from "./rules";
import type { ActionResult, Actor } from "./types";

const ok = (message: string, rentalId?: number): ActionResult => ({ ok: true, message, rentalId });
const fail = (message: string): ActionResult => ({ ok: false, message });

function requireRole(actor: Actor, role: Role, doing: string): ActionResult | null {
  return actor.role === role ? null : fail(`Only a ${role} can ${doing}.`);
}

/** Customers only see their own company's rentals. Others get "not found", never "forbidden". */
async function lockOwnRental(db: Db, actor: Actor, rentalId: number) {
  const rental = await rentals.lockRental(db, rentalId);
  return rental && rental.companyId === actor.companyId ? rental : null;
}

/** Another transaction booked the same unit at the same moment. Safe to retry. */
function isBookingConflict(error: unknown): boolean {
  const code = pgErrorCode(error);
  return code === PG_ERRORS.exclusionViolation || code === PG_ERRORS.deadlockDetected;
}

function wrongStatus(rentalId: number, status: RentalStatus, needed: string): ActionResult {
  return fail(`Rental #${rentalId} is ${STATUS_LABELS[status]}. ${needed}`);
}

// ---------- 1. Customer submits a request ----------

export type RequestInput = { start: string; end: string; items: { productId: string; quantity: number }[] };

export async function submitRequest(actor: Actor, input: RequestInput): Promise<ActionResult> {
  const denied = requireRole(actor, "customer", "submit a quote request");
  if (denied) return denied;
  if (!actor.companyId) return fail("Your account is not linked to a company.");
  if (!isValidRange(input)) return fail("Choose a start and end date in order.");
  const items = input.items.filter((item) => item.quantity > 0);
  if (!items.length) return fail("Add equipment to start your quote request.");

  return withTransaction(async (tx) => {
    // Same check the catalog shows. A request still reserves nothing.
    const available = await availableCounts(tx, input.start, input.end);
    const unknown = items.find((item) => !(item.productId in available));
    if (unknown) return fail("One of the requested items is no longer in the catalog.");
    const short = items.filter((item) => item.quantity > available[item.productId]);
    if (short.length) return fail("Adjust quantities or dates: not enough units are available for these dates.");

    const rentalId = await rentals.insertRental(tx, {
      companyId: actor.companyId!,
      requestedBy: actor.id,
      start: input.start,
      end: input.end,
    });
    for (const item of items) await rentals.insertLine(tx, rentalId, item.productId, item.quantity);
    return ok(`Request #${rentalId} submitted.`, rentalId);
  });
}

// ---------- 2. Coordinator issues the quote ----------

export async function issueQuote(actor: Actor, rentalId: number, ratesCents: Record<string, number>): Promise<ActionResult> {
  const denied = requireRole(actor, "coordinator", "issue quotes");
  if (denied) return denied;

  return withTransaction(async (tx) => {
    const rental = await rentals.lockRental(tx, rentalId);
    if (!rental) return fail(`Rental #${rentalId} was not found.`);
    if (rental.status !== "requested") return wrongStatus(rentalId, rental.status, "Only requested rentals can be quoted.");

    const lines = await rentals.listLines(tx, rentalId);
    const missing = lines.find((line) => !Number.isInteger(ratesCents[line.productId]) || ratesCents[line.productId] <= 0);
    if (missing) return fail(`Enter a daily rate above $0 for ${missing.productName}.`);

    // Snapshot the rates on the rental so later catalog changes don't affect this quote.
    for (const line of lines) await rentals.setQuotedRate(tx, rentalId, line.productId, ratesCents[line.productId]);
    const total = quoteTotalCents(
      lines.map((line) => ({ dailyRateCents: ratesCents[line.productId], quantity: line.quantity })),
      rentalDays({ start: rental.startDate, end: rental.endDate }),
    );
    await rentals.markQuoted(tx, rentalId, total, actor.id);
    return ok(`Quote issued for ${formatCents(total)}.`, rentalId);
  });
}

// ---------- 3. Customer accepts or declines ----------

/**
 * Accept a quote: recheck every line and reserve specific units, all in one transaction.
 * Two customers can race for the same unit, and both may see it as free. The chosen unit
 * rows are locked in asset-tag order, so the second transaction waits for the first.
 * The no_overlapping_unit_bookings exclusion constraint then refuses its insert. That
 * transaction rolls back completely and is retried; the retry sees the winner's booking
 * and reports a clear shortage instead.
 */
export async function acceptQuote(actor: Actor, rentalId: number): Promise<ActionResult> {
  const denied = requireRole(actor, "customer", "accept quotes");
  if (denied) return denied;

  for (let attempt = 1; ; attempt++) {
    try {
      return await withTransaction(async (tx) => {
        const rental = await lockOwnRental(tx, actor, rentalId);
        if (!rental) return fail(`Request #${rentalId} was not found.`);
        if (rental.status !== "quoted") return wrongStatus(rentalId, rental.status, "Only open quotes can be accepted.");

        const lines = await rentals.listLines(tx, rentalId);
        const freeUnits: Record<string, string[]> = {};
        for (const line of lines) {
          freeUnits[line.productId] = await inventory.findAssignableUnits(tx, line.productId, rental.startDate, rental.endDate);
        }
        const plan = planAssignments(lines, freeUnits);
        if (!plan.ok) {
          return fail(
            `Not enough equipment for ${formatRange({ start: rental.startDate, end: rental.endDate })}: ` +
              `${describeShortages(plan.shortages)}. Nothing was reserved, and your quote is still open.`,
          );
        }
        await inventory.lockUnits(tx, plan.picks.map((pick) => pick.unitTag), rentalId);
        for (const pick of plan.picks) await inventory.insertAssignment(tx, rentalId, pick.productId, pick.unitTag);
        await rentals.markDecided(tx, rentalId, "confirmed");
        return ok(`Quote accepted. Rental #${rentalId} is confirmed and your equipment is reserved.`, rentalId);
      });
    } catch (error) {
      if (isBookingConflict(error) && attempt < 3) continue;
      throw error;
    }
  }
}

export async function declineQuote(actor: Actor, rentalId: number): Promise<ActionResult> {
  const denied = requireRole(actor, "customer", "decline quotes");
  if (denied) return denied;

  return withTransaction(async (tx) => {
    const rental = await lockOwnRental(tx, actor, rentalId);
    if (!rental) return fail(`Request #${rentalId} was not found.`);
    if (rental.status !== "quoted") return wrongStatus(rentalId, rental.status, "Only open quotes can be declined.");
    await rentals.markDecided(tx, rentalId, "declined");
    return ok(`Quote declined. Request #${rentalId} is closed and nothing was reserved.`, rentalId);
  });
}

// ---------- 4. Coordinator replaces a unit flagged for maintenance ----------

export async function replaceUnit(actor: Actor, rentalId: number, assignmentId: number, newUnitTag: string): Promise<ActionResult> {
  const denied = requireRole(actor, "coordinator", "replace assigned units");
  if (denied) return denied;

  try {
    return await withTransaction(async (tx) => {
      const rental = await rentals.lockRental(tx, rentalId);
      if (!rental) return fail(`Rental #${rentalId} was not found.`);
      if (rental.status !== "confirmed") return wrongStatus(rentalId, rental.status, "Units can only be swapped before pickup.");

      const held = await inventory.lockHeldAssignments(tx, rentalId);
      const old = held.find((assignment) => assignment.id === assignmentId);
      if (!old) return fail("That assignment is no longer on this rental. Reload and try again.");
      const [oldUnit] = await inventory.lockUnits(tx, [old.unitTag], rentalId);
      if (oldUnit.condition !== "maintenance") return fail(`${old.unitTag} is serviceable and doesn't need replacing.`);

      const eligible = await inventory.findAssignableUnits(tx, old.productId, rental.startDate, rental.endDate);
      if (!eligible.includes(newUnitTag)) {
        return fail(`${newUnitTag} isn't available for these dates. Choose another unit.`);
      }
      await inventory.lockUnits(tx, [newUnitTag], rentalId);
      await inventory.markAssignmentReplaced(tx, old.id, actor.id);
      await inventory.insertAssignment(tx, rentalId, old.productId, newUnitTag);
      return ok(`Replaced ${old.unitTag} with ${newUnitTag} on rental #${rentalId}.`, rentalId);
    });
  } catch (error) {
    if (isBookingConflict(error)) {
      return fail(`${newUnitTag} was just booked by another rental. Choose another unit.`);
    }
    throw error;
  }
}

// ---------- 5. Warehouse records pickup ----------

/** `verifiedTags` are the asset tags the technician checked against the units in hand. */
export async function recordPickup(actor: Actor, rentalId: number, verifiedTags: string[]): Promise<ActionResult> {
  const denied = requireRole(actor, "warehouse", "record pickups");
  if (denied) return denied;

  try {
    return await withTransaction(async (tx) => {
      const rental = await rentals.lockRental(tx, rentalId);
      if (!rental) return fail(`Rental #${rentalId} was not found.`);
      if (rental.status !== "confirmed") return wrongStatus(rentalId, rental.status, "Only confirmed rentals can be picked up.");

      const held = await inventory.lockHeldAssignments(tx, rentalId);
      const tags = held.map((assignment) => assignment.unitTag);
      const unverified = tags.filter((tag) => !verifiedTags.includes(tag));
      if (unverified.length) return fail(`Verify every asset tag before pickup: ${unverified.join(", ")}.`);
      if (verifiedTags.some((tag) => !tags.includes(tag))) return fail("A verified tag isn't assigned to this rental. Reload and try again.");

      // Check actual custody, not scheduled dates.
      const units = await inventory.lockUnits(tx, tags, rentalId);
      const blockers = pickupBlockers(
        units.map((unit) => ({ unitTag: unit.tag, unitCondition: unit.condition, checkedOutOnRentalId: unit.checkedOutOnRentalId })),
      );
      if (blockers.length) return fail(`Pickup blocked. ${blockers.join(" ")}`);

      await inventory.markAssignmentsPickedUp(tx, rentalId);
      await rentals.markPickedUp(tx, rentalId, actor.id);
      return ok(`Pickup recorded for rental #${rentalId}: ${tags.join(", ")}.`, rentalId);
    });
  } catch (error) {
    // Backstop: the one_open_checkout_per_unit index refuses a second open checkout.
    if (pgErrorCode(error) === PG_ERRORS.uniqueViolation) {
      return fail("Pickup blocked. One of these units was just checked out on another rental.");
    }
    throw error;
  }
}

// ---------- 6. Warehouse records the return ----------

export async function recordReturn(
  actor: Actor,
  rentalId: number,
  conditions: Record<string, UnitCondition>,
): Promise<ActionResult> {
  const denied = requireRole(actor, "warehouse", "record returns");
  if (denied) return denied;

  return withTransaction(async (tx) => {
    const rental = await rentals.lockRental(tx, rentalId);
    if (!rental) return fail(`Rental #${rentalId} was not found.`);
    if (rental.status !== "picked_up") return wrongStatus(rentalId, rental.status, "Only picked-up rentals can be returned.");

    const held = await inventory.lockHeldAssignments(tx, rentalId);
    const unset = held.find((assignment) => !(conditions[assignment.unitTag] in CONDITION_LABELS));
    if (unset) return fail(`Choose a return condition for ${unset.unitTag}.`);
    await inventory.lockUnits(tx, held.map((assignment) => assignment.unitTag), rentalId);

    // The rental, its assignments, and each unit's condition change together.
    for (const assignment of held) {
      const condition = conditions[assignment.unitTag];
      await inventory.markAssignmentReturned(tx, assignment.id, condition);
      await inventory.setUnitCondition(tx, assignment.unitTag, condition);
    }
    await rentals.markReturned(tx, rentalId, actor.id);

    const maintenance = held.map((a) => a.unitTag).filter((tag) => conditions[tag] === "maintenance");
    if (!maintenance.length) return ok("Return recorded. All units are serviceable.", rentalId);
    const affected = await rentals.rentalsNeedingAttention(tx, maintenance);
    const flagged = affected.length
      ? ` Flagged upcoming ${affected.map((a) => `#${a.rentalId} (${a.unitTag})`).join(", ")} for a coordinator to replace.`
      : "";
    return ok(`Return recorded. Moved to maintenance: ${maintenance.join(", ")}.${flagged}`, rentalId);
  });
}
