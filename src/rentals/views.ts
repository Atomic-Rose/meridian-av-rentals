// Read models: shape database rows into what a page needs. No writes happen here.
import "server-only";
import { pool } from "@/db/pool";
import { findAssignableUnits } from "@/db/queries/inventory";
import { getRentalDetail } from "@/db/queries/rentals";
import { pickupBlockers } from "./rules";
import type { Actor, RentalDetail } from "./types";

/** A customer's own rental, or null. Other companies' rentals look exactly like missing ones. */
export async function getCustomerRental(actor: Actor, rentalId: number): Promise<RentalDetail | null> {
  if (actor.role !== "customer" || !Number.isInteger(rentalId)) return null;
  const rental = await getRentalDetail(pool, rentalId);
  return rental && rental.companyId === actor.companyId ? rental : null;
}

export type StaffRentalView = {
  rental: RentalDetail;
  /** For each flagged assignment id: units that could replace it, best first. */
  replacementOptions: Record<number, string[]>;
  /** Why pickup can't happen yet (maintenance or custody). Empty when it can. */
  pickupBlockers: string[];
};

export async function getStaffRentalView(rentalId: number): Promise<StaffRentalView | null> {
  if (!Number.isInteger(rentalId)) return null;
  const rental = await getRentalDetail(pool, rentalId);
  if (!rental) return null;
  const replacementOptions: Record<number, string[]> = {};
  if (rental.status === "confirmed") {
    for (const assignment of rental.assignments) {
      if (assignment.unitCondition === "maintenance") {
        replacementOptions[assignment.id] = await findAssignableUnits(pool, assignment.productId, rental.startDate, rental.endDate);
      }
    }
  }
  return {
    rental,
    replacementOptions,
    pickupBlockers: rental.status === "confirmed" ? pickupBlockers(rental.assignments) : [],
  };
}
