import { expect, test } from "@playwright/test";
import { acceptQuote, issueQuote, rentalStatus, resetDatabase, signedIn, submitRequest } from "./helpers";

test.beforeAll(resetDatabase);

test("a unit flagged at return blocks an upcoming rental that has no replacement", async ({ browser }) => {
  // Northwind books the only Livestream Kit for January.
  const noor = await signedIn(browser, "noor");
  const upcoming = await submitRequest(noor, { start: "2027-01-05", end: "2027-01-06" }, ["stream"]);
  const dana = await signedIn(browser, "dana");
  await issueQuote(dana, upcoming);
  expect(await acceptQuote(noor, upcoming)).toContain("confirmed");

  // The kit comes back from #1042 needing maintenance.
  const sam = await signedIn(browser, "sam");
  await sam.goto("/staff/rentals/1042");
  await sam.locator('[data-condition="LIVE-003"]').selectOption("maintenance");
  await sam.locator('[data-action="record-return"]').click();
  await expect(sam.locator("#flash")).toContainText(`Flagged upcoming #${upcoming} (LIVE-003) for a coordinator to replace.`);

  // The queue flags the rental and names the unit.
  await dana.goto("/staff/rentals");
  const row = dana.locator("tr", { has: dana.getByRole("link", { name: `Open rental #${upcoming}` }) });
  await expect(row).toContainText("Needs attention: LIVE-003");
  await expect(row).toContainText("Replace unit");

  // No eligible kit exists, so the flag stays visible.
  await dana.goto(`/staff/rentals/${upcoming}`);
  await expect(dana.locator("#attention-title")).toBeVisible();
  await expect(dana.locator('[data-no-replacement="LIVE-003"]')).toContainText("No other Livestream Kit is free for these dates");
  await dana.screenshot({ path: "test-results/screens/maintenance-no-replacement.png", fullPage: true });

  // Pickup is blocked on the server even if the technician tries.
  await sam.goto(`/staff/rentals/${upcoming}`);
  await expect(sam.locator("[data-pickup-blockers]")).toContainText("LIVE-003 needs maintenance");
  await sam.locator('[data-verify="LIVE-003"]').check();
  await sam.locator('[data-action="record-pickup"]').click();
  await expect(sam.locator("#flash")).toHaveText(
    "Pickup blocked. LIVE-003 needs maintenance. A coordinator must assign a replacement before pickup.",
  );
  expect(await rentalStatus(upcoming)).toBe("confirmed");
});
