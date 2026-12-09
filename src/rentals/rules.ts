// Rental rules as plain functions: no database, no framework.
// The workflow (src/rentals/workflow.ts) applies them inside database transactions,
// and the UI uses the same functions to decide what to show.

export type Role = "customer" | "coordinator" | "warehouse";
export type RentalStatus = "requested" | "quoted" | "confirmed" | "picked_up" | "returned" | "declined";
export type UnitCondition = "serviceable" | "maintenance";

export const STATUS_LABELS: Record<RentalStatus, string> = {
  requested: "Requested",
  quoted: "Quoted",
  confirmed: "Confirmed",
  picked_up: "Picked up",
  returned: "Returned",
  declined: "Declined",
};

export const CONDITION_LABELS: Record<UnitCondition, string> = {
  serviceable: "Serviceable",
  maintenance: "Needs maintenance",
};

/** The only status changes allowed. Mirrors the trigger in db/migrations/004_rental_rules.sql. */
export const ALLOWED_TRANSITIONS: Record<RentalStatus, readonly RentalStatus[]> = {
  requested: ["quoted"],
  quoted: ["confirmed", "declined"],
  confirmed: ["picked_up"],
  picked_up: ["returned"],
  returned: [],
  declined: [],
};

export function canTransition(from: RentalStatus, to: RentalStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function isStaff(role: Role): boolean {
  return role === "coordinator" || role === "warehouse";
}

// ---------- Dates ----------

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export type DateRange = { start: string; end: string };

export function isIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function isValidRange(range: DateRange): boolean {
  return isIsoDate(range.start) && isIsoDate(range.end) && range.start <= range.end;
}

/** Both dates count: a Friday-to-Saturday rental is two days. */
export function rentalDays(range: DateRange): number {
  const ms = Date.parse(`${range.end}T00:00:00Z`) - Date.parse(`${range.start}T00:00:00Z`);
  return Math.round(ms / 86_400_000) + 1;
}

/** Inclusive overlap: a rental ending on the day another begins still conflicts. */
export function rangesOverlap(a: DateRange, b: DateRange): boolean {
  return a.start <= b.end && b.start <= a.end;
}

// ---------- Money (always whole cents) ----------

export function lineTotalCents(dailyRateCents: number, quantity: number, days: number): number {
  return dailyRateCents * quantity * days;
}

export function quoteTotalCents(lines: { dailyRateCents: number; quantity: number }[], days: number): number {
  return lines.reduce((sum, line) => sum + lineTotalCents(line.dailyRateCents, line.quantity, days), 0);
}

/** "85", "85.5", "$1,085.00" -> cents. Returns null for anything else, or for $0. */
export function parseDollarsToCents(text: string): number | null {
  const match = /^\$?\s*(\d{1,6})(?:\.(\d{1,2}))?$/.exec(text.trim().replace(/,/g, ""));
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return cents > 0 ? cents : null;
}

// ---------- Assigning units ----------

export type LineRequest = { productId: string; productName: string; quantity: number };
export type Shortage = { productName: string; requested: number; available: number };
export type UnitPick = { productId: string; unitTag: string };

/**
 * Choose units for every line, or report every shortage. All or nothing:
 * if any line is short, no picks are returned.
 * `freeUnits` lists assignable asset tags per product, best choice first.
 */
export function planAssignments(
  lines: LineRequest[],
  freeUnits: Record<string, string[]>,
): { ok: true; picks: UnitPick[] } | { ok: false; shortages: Shortage[] } {
  const picks: UnitPick[] = [];
  const shortages: Shortage[] = [];
  for (const line of lines) {
    const tags = freeUnits[line.productId] ?? [];
    if (tags.length < line.quantity) {
      shortages.push({ productName: line.productName, requested: line.quantity, available: tags.length });
    } else {
      picks.push(...tags.slice(0, line.quantity).map((unitTag) => ({ productId: line.productId, unitTag })));
    }
  }
  return shortages.length ? { ok: false, shortages } : { ok: true, picks };
}

export function describeShortages(shortages: Shortage[]): string {
  return shortages.map((s) => `${s.productName} (requested ${s.requested}, available ${s.available})`).join("; ");
}

// ---------- Pickup ----------

export type PickupCheck = {
  unitTag: string;
  unitCondition: UnitCondition;
  /** Another rental that still has this unit checked out, if any. */
  checkedOutOnRentalId: number | null;
};

/** Reasons the warehouse cannot hand these units over yet. Empty means pickup can proceed. */
export function pickupBlockers(units: PickupCheck[]): string[] {
  const blockers: string[] = [];
  for (const unit of units) {
    if (unit.unitCondition === "maintenance") {
      blockers.push(`${unit.unitTag} needs maintenance. A coordinator must assign a replacement before pickup.`);
    }
    if (unit.checkedOutOnRentalId !== null) {
      blockers.push(`${unit.unitTag} is still checked out on rental #${unit.checkedOutOnRentalId}. Record that return first.`);
    }
  }
  return blockers;
}

/** What staff should do next, for the queue. */
export function nextStep(status: RentalStatus, needsAttention: boolean): string {
  if (needsAttention) return "Replace unit";
  return {
    requested: "Issue quote",
    quoted: "Awaiting customer",
    confirmed: "Record pickup",
    picked_up: "Record return",
    returned: "Complete",
    declined: "Closed",
  }[status];
}
