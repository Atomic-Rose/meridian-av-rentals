import { expect, test } from "@playwright/test";
import { signedIn } from "./helpers";

// Opt-in check: run the full suite, restart the app server, then run
//   E2E_AFTER_RESTART=1 npx playwright test 06-after-restart
// It does not reset the database; it reads what 04-full-workflow left behind.
test.skip(!process.env.E2E_AFTER_RESTART, "Set E2E_AFTER_RESTART=1 after restarting the app.");

test("the completed rental and the returned unit's condition survive a restart", async ({ browser }) => {
  const sam = await signedIn(browser, "sam");
  await sam.goto("/staff/rentals/1043");
  await expect(sam.getByRole("heading", { level: 1 })).toContainText("Returned");
  await expect(sam.locator("main")).toContainText("CAM-015");
  await expect(sam.locator("main")).toContainText("Needs maintenance");

  const avery = await signedIn(browser, "avery");
  await avery.goto("/requests/1043");
  await expect(avery.getByRole("heading", { level: 1 })).toContainText("Returned");
  await expect(avery.locator("main")).toContainText("$450.00");
});
