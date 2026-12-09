import { describe, expect, it } from "vitest";
import {
  canTransition,
  parseDollarsToCents,
  pickupBlockers,
  planAssignments,
  quoteTotalCents,
  rangesOverlap,
  rentalDays,
} from "@/rentals/rules";

describe("rental days", () => {
  it("counts both dates", () => {
    expect(rentalDays({ start: "2026-12-25", end: "2026-12-26" })).toBe(2); // Friday to Saturday
    expect(rentalDays({ start: "2026-12-22", end: "2026-12-22" })).toBe(1);
    expect(rentalDays({ start: "2026-12-31", end: "2027-01-02" })).toBe(3);
  });

  it("treats a shared start or end day as an overlap", () => {
    expect(rangesOverlap({ start: "2026-12-28", end: "2026-12-29" }, { start: "2026-12-29", end: "2026-12-30" })).toBe(true);
    expect(rangesOverlap({ start: "2026-12-28", end: "2026-12-29" }, { start: "2026-12-30", end: "2026-12-31" })).toBe(false);
  });
});

describe("money", () => {
  it("totals an FX30 at $85 and a Livestream Kit at $140 for two days as $450", () => {
    expect(quoteTotalCents([{ dailyRateCents: 8500, quantity: 1 }, { dailyRateCents: 14000, quantity: 1 }], 2)).toBe(45000);
  });

  it("parses dollar input to whole cents", () => {
    expect(parseDollarsToCents("85")).toBe(8500);
    expect(parseDollarsToCents("$1,085.5")).toBe(108550);
    expect(parseDollarsToCents("0.10")).toBe(10);
    for (const bad of ["", "abc", "0", "-5", "1.234", "85.00.1"]) expect(parseDollarsToCents(bad)).toBeNull();
  });
});

describe("status transitions", () => {
  it("allows only the documented path", () => {
    expect(canTransition("requested", "quoted")).toBe(true);
    expect(canTransition("quoted", "declined")).toBe(true);
    expect(canTransition("requested", "confirmed")).toBe(false);
    expect(canTransition("declined", "confirmed")).toBe(false);
    expect(canTransition("returned", "picked_up")).toBe(false);
  });
});

describe("assignment planning", () => {
  const lines = [
    { productId: "camera", productName: "Sony FX30 Camera", quantity: 1 },
    { productId: "stream", productName: "Livestream Kit", quantity: 1 },
  ];

  it("picks units for every line", () => {
    expect(planAssignments(lines, { camera: ["CAM-015", "CAM-014"], stream: ["LIVE-003"] })).toEqual({
      ok: true,
      picks: [
        { productId: "camera", unitTag: "CAM-015" },
        { productId: "stream", unitTag: "LIVE-003" },
      ],
    });
  });

  it("returns no picks at all when any line is short", () => {
    expect(planAssignments(lines, { camera: ["CAM-014"], stream: [] })).toEqual({
      ok: false,
      shortages: [{ productName: "Livestream Kit", requested: 1, available: 0 }],
    });
  });
});

describe("pickup blockers", () => {
  it("names units in maintenance and units still out on another rental", () => {
    expect(
      pickupBlockers([
        { unitTag: "CAM-015", unitCondition: "maintenance", checkedOutOnRentalId: null },
        { unitTag: "LIVE-003", unitCondition: "serviceable", checkedOutOnRentalId: 1042 },
        { unitTag: "MIC-021", unitCondition: "serviceable", checkedOutOnRentalId: null },
      ]),
    ).toEqual([
      "CAM-015 needs maintenance. A coordinator must assign a replacement before pickup.",
      "LIVE-003 is still checked out on rental #1042. Record that return first.",
    ]);
  });
});
