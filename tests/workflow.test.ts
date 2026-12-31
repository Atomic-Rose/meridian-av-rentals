// Runs the rental workflow against a real PostgreSQL database (meridian_test).
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { pool } from "@/db/pool";
import { availableCounts } from "@/db/queries/catalog";
import { getRentalDetail } from "@/db/queries/rentals";
import { findActor } from "@/db/queries/users";
import * as workflow from "@/rentals/workflow";
import type { Actor } from "@/rentals/types";
import { reset } from "../scripts/reset.mjs";

let avery: Actor, noor: Actor, jules: Actor, dana: Actor, sam: Actor;

beforeEach(async () => {
  await reset(process.env.DATABASE_URL, { log: () => {} });
  [avery, noor, jules, dana, sam] = await Promise.all(
    ["user_avery", "user_noor", "user_jules", "user_dana", "user_sam"].map(async (id) => (await findActor(pool, id))!),
  );
});
afterAll(() => pool.end());

async function detail(id: number) {
  return (await getRentalDetail(pool, id))!;
}

/** Submit and quote at catalog rates. Returns the rental id. */
async function quotedRequest(customer: Actor, start: string, end: string, items: Record<string, number>) {
  const submitted = await workflow.submitRequest(customer, {
    start,
    end,
    items: Object.entries(items).map(([productId, quantity]) => ({ productId, quantity })),
  });
  expect(submitted).toMatchObject({ ok: true });
  const id = submitted.ok ? submitted.rentalId! : 0;
  const rates = Object.fromEntries((await detail(id)).lines.map((line) => [line.productId, line.catalogDailyRateCents]));
  expect(await workflow.issueQuote(dana, id, rates)).toMatchObject({ ok: true });
  return id;
}

describe("customer → coordinator → customer → warehouse", () => {
  it("runs one request through to return and totals $450", async () => {
    const submitted = await workflow.submitRequest(avery, {
      start: "2026-12-22",
      end: "2026-12-23",
      items: [{ productId: "camera", quantity: 1 }, { productId: "stream", quantity: 1 }],
    });
    expect(submitted).toEqual({ ok: true, message: "Request #1043 submitted.", rentalId: 1043 });
    expect((await detail(1043)).status).toBe("requested");
    expect((await detail(1043)).assignments).toEqual([]);
    expect(await availableCounts(pool, "2026-12-22", "2026-12-23")).toMatchObject({ camera: 2, stream: 1 });

    expect(await workflow.issueQuote(dana, 1043, { camera: 8500, stream: 14000 })).toMatchObject({
      ok: true,
      message: "Quote issued for $450.00.",
    });
    const quoted = await detail(1043);
    expect(quoted.quotedTotalCents).toBe(45000);
    expect(quoted.lines.map((line) => line.quotedDailyRateCents)).toEqual([8500, 14000]);
    expect(await availableCounts(pool, "2026-12-22", "2026-12-23")).toMatchObject({ camera: 2, stream: 1 });

    // Catalog price changes after quoting don't affect the issued quote.
    await pool.query("UPDATE products SET daily_rate_cents = 9900 WHERE id = 'camera'");
    expect((await detail(1043)).lines[0].quotedDailyRateCents).toBe(8500);

    expect(await workflow.acceptQuote(avery, 1043)).toMatchObject({ ok: true });
    const confirmed = await detail(1043);
    expect(confirmed.status).toBe("confirmed");
    // CAM-014 is still out on #1042, so the shelf unit CAM-015 is preferred.
    expect(confirmed.assignments.map((a) => a.unitTag)).toEqual(["CAM-015", "LIVE-003"]);

    // Prior rental still out: LIVE-003 hasn't come back from #1042, whatever the calendar says.
    const blocked = await workflow.recordPickup(sam, 1043, ["CAM-015", "LIVE-003"]);
    expect(blocked).toEqual({
      ok: false,
      message: "Pickup blocked. LIVE-003 is still checked out on rental #1042. Record that return first.",
    });
    expect((await detail(1043)).status).toBe("confirmed");

    expect(await workflow.recordReturn(sam, 1042, { "CAM-014": "serviceable", "LIVE-003": "serviceable" })).toMatchObject({ ok: true });
    expect(await workflow.recordPickup(sam, 1043, ["CAM-015"])).toMatchObject({ ok: false, message: "Verify every asset tag before pickup: LIVE-003." });
    expect(await workflow.recordPickup(sam, 1043, ["CAM-015", "LIVE-003"])).toMatchObject({ ok: true });
    expect((await detail(1043)).status).toBe("picked_up");

    const returned = await workflow.recordReturn(sam, 1043, { "CAM-015": "maintenance", "LIVE-003": "serviceable" });
    expect(returned).toMatchObject({ ok: true, message: "Return recorded. Moved to maintenance: CAM-015." });
    const done = await detail(1043);
    expect(done.status).toBe("returned");
    expect(done.assignments.map((a) => [a.unitTag, a.returnCondition, a.unitCondition])).toEqual([
      ["CAM-015", "maintenance", "maintenance"],
      ["LIVE-003", "serviceable", "serviceable"],
    ]);
    // The maintenance camera is excluded; the serviceable kit can be rented again.
    expect(await availableCounts(pool, "2027-01-05", "2027-01-06")).toMatchObject({ camera: 1, stream: 1 });
  });
});

describe("permissions and status rules", () => {
  it("enforces roles, company ownership, and valid transitions", async () => {
    const id = await quotedRequest(avery, "2026-12-28", "2026-12-29", { mic: 1 });

    expect(await workflow.issueQuote(avery, 1042, { camera: 1 })).toMatchObject({ ok: false, message: "Only a coordinator can issue quotes." });
    expect(await workflow.issueQuote(sam, id, { camera: 1 })).toMatchObject({ ok: false, message: "Only a coordinator can issue quotes." });
    expect(await workflow.recordPickup(dana, id, [])).toMatchObject({ ok: false, message: "Only a warehouse can record pickups." });
    expect(await workflow.recordReturn(avery, 1042, {})).toMatchObject({ ok: false, message: "Only a warehouse can record returns." });
    expect(await workflow.recordReturn(dana, 1042, {})).toMatchObject({ ok: false, message: "Only a warehouse can record returns." });
    expect(await workflow.acceptQuote(sam, id)).toMatchObject({ ok: false });
    expect(await workflow.submitRequest(dana, { start: "2026-12-28", end: "2026-12-29", items: [{ productId: "mic", quantity: 1 }] })).toMatchObject({ ok: false });

    // Another company can't see or act on Harborline's quote.
    expect(await workflow.acceptQuote(noor, id)).toEqual({ ok: false, message: `Request #${id} was not found.` });
    expect(await workflow.declineQuote(noor, id)).toEqual({ ok: false, message: `Request #${id} was not found.` });

    expect(await workflow.issueQuote(dana, id, { mic: 3500 })).toMatchObject({ ok: false, message: expect.stringContaining("is Quoted") });
    expect(await workflow.acceptQuote(avery, id)).toMatchObject({ ok: true });
    expect(await workflow.acceptQuote(avery, id)).toMatchObject({ ok: false, message: expect.stringContaining("is Confirmed") });
    expect(await workflow.declineQuote(avery, id)).toMatchObject({ ok: false });
    expect((await detail(id)).assignments).toHaveLength(1);

    // The database refuses invalid status changes even if application code is bypassed.
    await expect(pool.query("UPDATE rentals SET status = 'requested' WHERE id = $1", [id])).rejects.toThrow(/cannot move from confirmed to requested/);
  });

  it("declining leaves inventory available", async () => {
    const id = await quotedRequest(noor, "2026-12-28", "2026-12-29", { stream: 1 });
    expect(await workflow.declineQuote(noor, id)).toMatchObject({ ok: true });
    expect((await detail(id)).status).toBe("declined");
    expect(await availableCounts(pool, "2026-12-28", "2026-12-29")).toMatchObject({ stream: 1 });
  });

  it("rejects bad rates and bad dates", async () => {
    const submitted = await workflow.submitRequest(avery, { start: "2026-12-30", end: "2026-12-29", items: [{ productId: "mic", quantity: 1 }] });
    expect(submitted).toMatchObject({ ok: false, message: "Choose a start and end date in order." });
    const id = (await workflow.submitRequest(avery, { start: "2026-12-29", end: "2026-12-30", items: [{ productId: "mic", quantity: 2 }] })) as { rentalId: number };
    expect(await workflow.issueQuote(dana, id.rentalId, { mic: 0 })).toMatchObject({ ok: false });
    expect(await workflow.submitRequest(avery, { start: "2026-12-29", end: "2026-12-30", items: [{ productId: "mic", quantity: 3 }] })).toMatchObject({ ok: false });
  });
});

describe("conflict prevention", () => {
  it("lets exactly one of two simultaneous acceptances take the last kit", async () => {
    for (let round = 0; round < 5; round++) {
      if (round > 0) await reset(process.env.DATABASE_URL, { log: () => {} });
      const northwind = await quotedRequest(noor, "2026-12-28", "2026-12-29", { stream: 1 });
      const juniper = await quotedRequest(jules, "2026-12-29", "2026-12-30", { stream: 1 }); // shares Dec 29

      const results = await Promise.all([workflow.acceptQuote(noor, northwind), workflow.acceptQuote(jules, juniper)]);
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      const loser = results.find((result) => !result.ok)!;
      expect(loser.message).toContain("Livestream Kit (requested 1, available 0)");

      const rentals = [await detail(northwind), await detail(juniper)];
      expect(rentals.map((r) => r.status).sort()).toEqual(["confirmed", "quoted"]);
      expect(rentals.find((r) => r.status === "quoted")!.assignments).toHaveLength(0);
      expect(rentals.find((r) => r.status === "confirmed")!.assignments.map((a) => a.unitTag)).toEqual(["LIVE-003"]);
    }
  });

  it("allows back-to-back rentals that don't share a day", async () => {
    const first = await quotedRequest(noor, "2026-12-28", "2026-12-29", { stream: 1 });
    const second = await quotedRequest(jules, "2026-12-30", "2026-12-31", { stream: 1 });
    expect(await workflow.acceptQuote(noor, first)).toMatchObject({ ok: true });
    expect(await workflow.acceptQuote(jules, second)).toMatchObject({ ok: true });
  });

  it("refuses overlapping bookings at the database level", async () => {
    // #1042 holds LIVE-003 for Dec 20-21. Try to book it for Dec 21-22 by writing SQL directly.
    const id = await quotedRequest(noor, "2026-12-21", "2026-12-22", { mic: 1 });
    await expect(
      pool.query(
        `INSERT INTO rental_assignments (rental_id, product_id, unit_tag, period)
         VALUES ($1, 'stream', 'LIVE-003', daterange('2026-12-21', '2026-12-22', '[]'))`,
        [id],
      ),
    ).rejects.toMatchObject({ code: "23P01" });
  });

  it("allows only one acceptance when the same customer double-submits", async () => {
    const id = await quotedRequest(avery, "2027-01-05", "2027-01-06", { mic: 2 });
    const results = await Promise.all([workflow.acceptQuote(avery, id), workflow.acceptQuote(avery, id)]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect((await detail(id)).assignments).toHaveLength(2);
  });
});

describe("maintenance affects a later confirmed rental", () => {
  /** #1042 returns CAM-014 for maintenance while an upcoming rental already holds it. */
  async function flaggedUpcomingRental() {
    const upcoming = await quotedRequest(noor, "2026-12-28", "2026-12-29", { camera: 1 });
    const other = await quotedRequest(jules, "2026-12-28", "2026-12-29", { camera: 1 });
    expect(await workflow.acceptQuote(noor, upcoming)).toMatchObject({ ok: true }); // gets CAM-015 (on the shelf)
    expect(await workflow.acceptQuote(jules, other)).toMatchObject({ ok: true }); // gets CAM-014
    expect((await detail(other)).assignments[0].unitTag).toBe("CAM-014");

    const result = await workflow.recordReturn(sam, 1042, { "CAM-014": "maintenance", "LIVE-003": "serviceable" });
    expect(result).toMatchObject({
      ok: true,
      message: `Return recorded. Moved to maintenance: CAM-014. Flagged upcoming #${other} (CAM-014) for a coordinator to replace.`,
    });
    return { upcoming, other };
  }

  it("flags the rental, blocks pickup, and keeps the flag when no replacement exists", async () => {
    const { other } = await flaggedUpcomingRental();
    expect((await detail(other)).attentionTags).toEqual(["CAM-014"]);

    expect(await workflow.recordPickup(sam, other, ["CAM-014"])).toEqual({
      ok: false,
      message: "Pickup blocked. CAM-014 needs maintenance. A coordinator must assign a replacement before pickup.",
    });
    // CAM-015 is booked by the other rental for the same dates, so there's nothing to swap in.
    const assignmentId = (await detail(other)).assignments[0].id;
    expect(await workflow.replaceUnit(dana, other, assignmentId, "CAM-015")).toMatchObject({
      ok: false,
      message: "CAM-015 isn't available for these dates. Choose another unit.",
    });
    expect((await detail(other)).attentionTags).toEqual(["CAM-014"]);
  });

  it("lets a coordinator swap in an eligible unit, which clears the flag", async () => {
    // An upcoming rental takes the shelf camera, CAM-015 (CAM-014 is out on #1042).
    const later = await quotedRequest(avery, "2027-01-10", "2027-01-11", { camera: 1 });
    expect(await workflow.acceptQuote(avery, later)).toMatchObject({ ok: true });
    const held = (await detail(later)).assignments[0];
    expect(held.unitTag).toBe("CAM-015");

    // An earlier rental also uses CAM-015 and brings it back needing maintenance.
    const earlier = await quotedRequest(noor, "2026-12-24", "2026-12-25", { camera: 1 });
    expect(await workflow.acceptQuote(noor, earlier)).toMatchObject({ ok: true });
    expect(await workflow.recordPickup(sam, earlier, ["CAM-015"])).toMatchObject({ ok: true });
    expect(await workflow.recordReturn(sam, earlier, { "CAM-015": "maintenance" })).toMatchObject({
      ok: true,
      message: `Return recorded. Moved to maintenance: CAM-015. Flagged upcoming #${later} (CAM-015) for a coordinator to replace.`,
    });
    expect((await detail(later)).attentionTags).toEqual(["CAM-015"]);

    // Only a coordinator may replace, and only with an eligible unit of the same product.
    expect(await workflow.replaceUnit(sam, later, held.id, "CAM-014")).toMatchObject({ ok: false });
    expect(await workflow.replaceUnit(dana, later, held.id, "MIC-021")).toMatchObject({ ok: false });
    expect(await workflow.replaceUnit(dana, later, held.id, "CAM-014")).toMatchObject({
      ok: true,
      message: `Replaced CAM-015 with CAM-014 on rental #${later}.`,
    });
    const fixed = await detail(later);
    expect(fixed.attentionTags).toEqual([]);
    expect(fixed.assignments.map((a) => a.unitTag)).toEqual(["CAM-014"]);

    // CAM-014 is still physically out on #1042, so pickup waits for that return.
    expect(await workflow.recordPickup(sam, later, ["CAM-014"])).toMatchObject({
      ok: false,
      message: "Pickup blocked. CAM-014 is still checked out on rental #1042. Record that return first.",
    });
    expect(await workflow.recordReturn(sam, 1042, { "CAM-014": "serviceable", "LIVE-003": "serviceable" })).toMatchObject({ ok: true });
    expect(await workflow.recordPickup(sam, later, ["CAM-014"])).toMatchObject({ ok: true });
  });
});
