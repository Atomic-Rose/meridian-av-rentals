"use server";

// Server actions: the only way the browser changes rental data.
// Each one re-reads the session, validates its input, and hands off to the workflow,
// which checks role, company ownership, and status inside a transaction.
// Never trust anything the browser sends, including ids, roles, or prices.
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getCurrentActor } from "@/lib/session";
import { parseDollarsToCents } from "@/rentals/rules";
import type { ActionResult, Actor } from "@/rentals/types";
import * as workflow from "@/rentals/workflow";

const rentalId = z.coerce.number().int().positive();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const unitTag = z.string().min(1).max(40);

/** Shared wrapper: require a session, run the use case, refresh pages on success. */
async function run(work: (actor: Actor) => Promise<ActionResult>): Promise<ActionResult> {
  const actor = await getCurrentActor();
  if (!actor) return { ok: false, message: "Your session has ended. Sign in again to continue." };
  try {
    const result = await work(actor);
    // Rentals appear on several pages (queues, details, catalog availability), so refresh them all.
    if (result.ok) revalidatePath("/", "layout");
    return result;
  } catch (error) {
    console.error(error);
    return { ok: false, message: "Something went wrong saving that change. Nothing was saved. Try again." };
  }
}

function invalid(): ActionResult {
  return { ok: false, message: "That request wasn't valid. Reload the page and try again." };
}

// ---------- Customer ----------

const requestSchema = z.object({
  start: isoDate,
  end: isoDate,
  items: z.array(z.object({ productId: z.string().min(1), quantity: z.number().int().min(1).max(99) })).min(1).max(20),
});

export async function submitQuoteRequest(input: unknown): Promise<ActionResult> {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return invalid();
  return run((actor) => workflow.submitRequest(actor, parsed.data));
}

export async function acceptQuote(id: unknown): Promise<ActionResult> {
  const parsed = rentalId.safeParse(id);
  if (!parsed.success) return invalid();
  return run((actor) => workflow.acceptQuote(actor, parsed.data));
}

export async function declineQuote(id: unknown): Promise<ActionResult> {
  const parsed = rentalId.safeParse(id);
  if (!parsed.success) return invalid();
  return run((actor) => workflow.declineQuote(actor, parsed.data));
}

// ---------- Coordinator ----------

/** Rates arrive as the dollar text the coordinator typed, keyed by product id. */
export async function issueQuote(id: unknown, rates: unknown): Promise<ActionResult> {
  const parsed = z.object({ id: rentalId, rates: z.record(z.string(), z.string().max(20)) }).safeParse({ id, rates });
  if (!parsed.success) return invalid();
  const ratesCents: Record<string, number> = {};
  for (const [productId, text] of Object.entries(parsed.data.rates)) {
    const cents = parseDollarsToCents(text);
    if (cents === null) return { ok: false, message: "Enter each daily rate as dollars and cents above $0, for example 85.00." };
    ratesCents[productId] = cents;
  }
  return run((actor) => workflow.issueQuote(actor, parsed.data.id, ratesCents));
}

export async function replaceUnit(id: unknown, assignmentId: unknown, newUnitTag: unknown): Promise<ActionResult> {
  const parsed = z
    .object({ id: rentalId, assignmentId: z.coerce.number().int().positive(), newUnitTag: unitTag })
    .safeParse({ id, assignmentId, newUnitTag });
  if (!parsed.success) return { ok: false, message: "Choose a replacement unit." };
  return run((actor) => workflow.replaceUnit(actor, parsed.data.id, parsed.data.assignmentId, parsed.data.newUnitTag));
}

// ---------- Warehouse ----------

export async function recordPickup(id: unknown, verifiedTags: unknown): Promise<ActionResult> {
  const parsed = z.object({ id: rentalId, verifiedTags: z.array(unitTag).max(50) }).safeParse({ id, verifiedTags });
  if (!parsed.success) return invalid();
  return run((actor) => workflow.recordPickup(actor, parsed.data.id, parsed.data.verifiedTags));
}

export async function recordReturn(id: unknown, conditions: unknown): Promise<ActionResult> {
  const parsed = z
    .object({ id: rentalId, conditions: z.record(unitTag, z.enum(["serviceable", "maintenance"])) })
    .safeParse({ id, conditions });
  if (!parsed.success) return { ok: false, message: "Choose a return condition for every unit." };
  return run((actor) => workflow.recordReturn(actor, parsed.data.id, parsed.data.conditions));
}
