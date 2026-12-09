import type { RentalStatus, Role, UnitCondition } from "./rules";

/** The signed-in person, loaded fresh from the database on every request. */
export type Actor = {
  id: string;
  name: string;
  email: string;
  role: Role;
  companyId: string | null;
  companyName: string | null;
};

export type Product = {
  id: string;
  name: string;
  category: string;
  spec: string;
  dailyRateCents: number;
  imagePath: string;
};

export type RentalSummary = {
  id: number;
  companyId: string;
  companyName: string;
  startDate: string;
  endDate: string;
  status: RentalStatus;
  quotedTotalCents: number | null;
  equipment: string;
  /** Asset tags on this confirmed rental that were flagged for maintenance. */
  attentionTags: string[];
};

export type RentalLine = {
  productId: string;
  productName: string;
  quantity: number;
  quotedDailyRateCents: number | null;
  catalogDailyRateCents: number;
};

export type Assignment = {
  id: number;
  productId: string;
  productName: string;
  unitTag: string;
  unitCondition: UnitCondition;
  holdsInventory: boolean;
  verifiedAt: Date | null;
  pickedUpAt: Date | null;
  returnedAt: Date | null;
  returnCondition: UnitCondition | null;
  /** Another rental that still has this unit checked out (not returned), if any. */
  checkedOutOnRentalId: number | null;
};

export type RentalDetail = RentalSummary & {
  lines: RentalLine[];
  /** Current assignments. Units swapped out by a coordinator are not included. */
  assignments: Assignment[];
};

/** What every server action returns to the form that called it. */
export type ActionResult = { ok: true; message: string; rentalId?: number } | { ok: false; message: string };
