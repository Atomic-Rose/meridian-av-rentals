// The main demo, run last so its end state is left in the database for the restart check.
import { expect, test } from "@playwright/test";
import { acceptQuote, heldTags, issueQuote, query, rentalStatus, resetDatabase, signedIn, submitRequest } from "./helpers";

test.beforeAll(resetDatabase);

test("customer → coordinator → customer → warehouse on one reference, with both exception paths", async ({ browser }) => {
  // ---- Customer submits: FX30 + Livestream Kit, Dec 22-23 ----
  const avery = await signedIn(browser, "avery");
  await expect(avery).toHaveURL(/\/catalog$/);
  await expect(avery.locator("[data-add=camera]")).toBeEnabled();
  await avery.locator("[data-add=camera]").click();
  await avery.locator("[data-add=stream]").click();
  await avery.locator("#review-quote").click();
  await expect(avery.getByRole("dialog")).toContainText("Requesting as Harborline Productions");
  await expect(avery.getByRole("dialog")).toContainText("2 days");
  await expect(avery.getByRole("dialog")).toContainText("Estimated total $450.00");
  await avery.screenshot({ path: "test-results/screens/quote-dialog.png" });
  await avery.locator("#submit-quote").click();
  await expect(avery.locator("#view-submitted")).toHaveText("View request #1043");
  const ref = 1043;
  expect(await rentalStatus(ref)).toBe("requested");
  expect(await heldTags(ref)).toEqual([]); // a request reserves nothing

  // ---- Coordinator issues the quote ----
  const dana = await signedIn(browser, "dana");
  await expect(dana).toHaveURL(/\/staff\/rentals$/);
  await expect(dana.getByRole("link", { name: `Open rental #${ref}` })).toBeVisible();
  await dana.getByRole("link", { name: `Open rental #${ref}` }).click();
  await expect(dana.locator('[data-rate="camera"]')).toHaveValue("85.00");
  await expect(dana.locator('[data-rate="stream"]')).toHaveValue("140.00");
  await expect(dana.locator("#quote-preview")).toHaveText("$450.00");
  await dana.screenshot({ path: "test-results/screens/staff-requested.png", fullPage: true });
  await dana.locator('[data-action="issue-quote"]').click();
  await expect(dana.locator("#flash")).toHaveText("Quote issued for $450.00.");
  await expect(dana.getByRole("heading", { level: 1 })).toContainText("Quoted");
  const [quoted] = await query<{ quoted_total_cents: number }>("SELECT quoted_total_cents FROM rentals WHERE id = $1", [ref]);
  expect(quoted.quoted_total_cents).toBe(45000);
  expect(await heldTags(ref)).toEqual([]); // a quote reserves nothing either

  // ---- Customer accepts from My requests ----
  await avery.goto("/requests");
  await avery.getByRole("link", { name: `Open request #${ref}` }).click();
  await expect(avery.getByRole("heading", { level: 1 })).toContainText("Quoted");
  await expect(avery.locator("dl")).toContainText("$450.00");
  await avery.screenshot({ path: "test-results/screens/customer-quoted.png", fullPage: true });
  await avery.locator('[data-action="accept-quote"]').click();
  await expect(avery.locator("#flash")).toContainText(`Rental #${ref} is confirmed`);
  await expect(avery.locator('[data-action="accept-quote"]')).toHaveCount(0);
  expect(await heldTags(ref)).toEqual(["CAM-015", "LIVE-003"]);

  // An upcoming Northwind rental takes the other shelf camera... CAM-015 is reserved for Dec 22-23 only,
  // so Dec 28-29 can use it too. It is chosen because CAM-014 is still out on #1042.
  const noor = await signedIn(browser, "noor");
  const upcoming = await submitRequest(noor, { start: "2026-12-28", end: "2026-12-29" }, ["camera"]);
  await issueQuote(dana, upcoming);
  expect(await acceptQuote(noor, upcoming)).toContain("confirmed");
  expect(await heldTags(upcoming)).toEqual(["CAM-015"]);

  // ---- Warehouse: pickup blocked while LIVE-003 is still out on #1042 ----
  const sam = await signedIn(browser, "sam");
  await sam.goto(`/staff/rentals/${ref}`);
  await expect(sam.getByRole("heading", { level: 1 })).toContainText("Confirmed");
  await expect(sam.locator("#assigned-title")).toBeVisible();
  await expect(sam.locator("[data-pickup-blockers]")).toContainText("LIVE-003 is still checked out on rental #1042");
  await sam.locator('[data-verify="CAM-015"]').check();
  await sam.locator('[data-verify="LIVE-003"]').check();
  await sam.screenshot({ path: "test-results/screens/pickup-blocked-custody.png", fullPage: true });
  await sam.locator('[data-action="record-pickup"]').click();
  await expect(sam.locator("#flash")).toHaveText(
    "Pickup blocked. LIVE-003 is still checked out on rental #1042. Record that return first.",
  );
  expect(await rentalStatus(ref)).toBe("confirmed");

  // Return #1042 (seeded as Picked up), then pickup succeeds.
  await sam.goto("/staff/rentals/1042");
  await sam.locator('[data-action="record-return"]').click();
  await expect(sam.locator("#flash")).toHaveText("Return recorded. All units are serviceable.");
  await sam.goto(`/staff/rentals/${ref}`);
  await sam.locator('[data-verify="CAM-015"]').check();
  await sam.locator('[data-verify="LIVE-003"]').check();
  await sam.locator('[data-action="record-pickup"]').click();
  await expect(sam.locator("#flash")).toHaveText(`Pickup recorded for rental #${ref}: CAM-015, LIVE-003.`);
  await expect(sam.getByRole("heading", { level: 1 })).toContainText("Picked up");

  // ---- Return with the camera needing maintenance ----
  await sam.locator('[data-condition="CAM-015"]').selectOption("maintenance");
  await expect(sam.getByText("Will be unavailable after return: CAM-015.")).toBeVisible();
  await sam.locator('[data-action="record-return"]').click();
  await expect(sam.locator("#flash")).toHaveText(
    `Return recorded. Moved to maintenance: CAM-015. Flagged upcoming #${upcoming} (CAM-015) for a coordinator to replace.`,
  );
  await expect(sam.getByRole("heading", { level: 1 })).toContainText("Returned");
  await sam.screenshot({ path: "test-results/screens/staff-returned.png", fullPage: true });
  const [camera] = await query<{ condition: string }>("SELECT condition FROM units WHERE tag = 'CAM-015'");
  expect(camera.condition).toBe("maintenance");

  // ---- The affected upcoming rental: flagged, pickup blocked, then replaced by a coordinator ----
  await sam.goto(`/staff/rentals/${upcoming}`);
  await expect(sam.locator("[data-pickup-blockers]")).toContainText("CAM-015 needs maintenance");
  await dana.goto("/staff/rentals");
  await expect(dana.locator("tr", { has: dana.getByRole("link", { name: `Open rental #${upcoming}` }) })).toContainText(
    "Needs attention: CAM-015",
  );
  await dana.goto(`/staff/rentals/${upcoming}`);
  await expect(dana.locator('[data-replacement-for="CAM-015"]')).toHaveValue("CAM-014");
  await dana.screenshot({ path: "test-results/screens/maintenance-replace.png", fullPage: true });
  await dana.locator('[data-action="replace-unit"]').click();
  await expect(dana.locator("#flash")).toHaveText(`Replaced CAM-015 with CAM-014 on rental #${upcoming}.`);
  await expect(dana.locator("#attention-title")).toHaveCount(0);
  expect(await heldTags(upcoming)).toEqual(["CAM-014"]);

  // ---- Customer sees the completed rental; the maintenance camera leaves catalog availability ----
  await avery.goto(`/requests/${ref}`);
  await expect(avery.getByRole("heading", { level: 1 })).toContainText("Returned");
  await avery.goto("/catalog?start=2027-02-01&end=2027-02-02");
  await expect(avery.locator("article", { hasText: "Sony FX30 Camera" })).toContainText("1 available");
  // On Dec 28-29, CAM-014 is booked by the upcoming rental and CAM-015 is in maintenance.
  await avery.goto("/catalog?start=2026-12-28&end=2026-12-29");
  await expect(avery.locator("article", { hasText: "Sony FX30 Camera" })).toContainText("Unavailable for these dates");
  await expect(avery.locator("[data-add=camera]")).toBeDisabled();
});
