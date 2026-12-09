import { expect, test } from "@playwright/test";
import { heldTags, issueQuote, rentalStatus, resetDatabase, signedIn, submitRequest } from "./helpers";

test.beforeAll(resetDatabase);

test("two sessions accepting quotes for the last kit at the same time: exactly one confirms", async ({ browser }) => {
  const noor = await signedIn(browser, "noor");
  const jules = await signedIn(browser, "jules");
  // Dec 28-29 and Dec 29-30 share Dec 29, so they overlap.
  const northwind = await submitRequest(noor, { start: "2026-12-28", end: "2026-12-29" }, ["stream"]);
  const juniper = await submitRequest(jules, { start: "2026-12-29", end: "2026-12-30" }, ["stream"]);

  const dana = await signedIn(browser, "dana");
  await issueQuote(dana, northwind);
  await issueQuote(dana, juniper);

  await noor.goto(`/requests/${northwind}`);
  await jules.goto(`/requests/${juniper}`);
  const acceptNoor = noor.locator('[data-action="accept-quote"]');
  const acceptJules = jules.locator('[data-action="accept-quote"]');
  await Promise.all([acceptNoor.waitFor(), acceptJules.waitFor()]);
  await Promise.all([acceptNoor.click(), acceptJules.click()]);
  await Promise.all([expect(noor.locator("#flash")).toBeVisible(), expect(jules.locator("#flash")).toBeVisible()]);

  const statuses = [await rentalStatus(northwind), await rentalStatus(juniper)];
  expect(statuses.sort()).toEqual(["confirmed", "quoted"]);
  const [winner, loser] = statuses[0] === "confirmed" ? [northwind, juniper] : [juniper, northwind];
  // Re-read after sorting: identify by database status.
  const winnerId = (await rentalStatus(northwind)) === "confirmed" ? northwind : juniper;
  const loserId = winnerId === northwind ? juniper : northwind;
  expect(await heldTags(winnerId)).toEqual(["LIVE-003"]);
  expect(await heldTags(loserId)).toEqual([]);
  void winner;
  void loser;

  const loserPage = loserId === northwind ? noor : jules;
  await expect(loserPage.locator("#flash")).toContainText("Livestream Kit (requested 1, available 0)");
  await expect(loserPage.getByRole("heading", { level: 1 })).toContainText("Quoted");
  await expect(loserPage.locator('[data-action="accept-quote"]')).toBeVisible();
});
