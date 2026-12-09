import { expect, type Browser, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import pg from "pg";

export const PASSWORD = "meridian-demo";
export const ACCOUNTS = {
  avery: "avery@harborline.example", // Harborline Productions (owns #1042)
  noor: "noor@northwind.example", // Northwind Studio
  jules: "jules@juniper.example", // Juniper Live Events
  dana: "dana@meridian.example", // rental coordinator
  sam: "sam@meridian.example", // warehouse technician
} as const;
export type Person = keyof typeof ACCOUNTS;

/** Rebuild the database from the migrations and seed (scripts/reset.mjs). */
export async function resetDatabase() {
  execFileSync(process.execPath, ["scripts/reset.mjs"], { env: process.env, stdio: "ignore" });
}

export async function query<T extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    return (await client.query<T>(sql, params)).rows;
  } finally {
    await client.end();
  }
}

/** A fresh browser session (its own cookies) signed in as one person. */
export async function signedIn(browser: Browser, person: Person, viewport = { width: 1340, height: 900 }): Promise<Page> {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(ACCOUNTS[person]);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/sign-in/);
  return page;
}

/** Customer: build a quote in the catalog and submit it. Returns the new reference number. */
export async function submitRequest(page: Page, dates: { start: string; end: string }, products: string[]) {
  await page.goto(`/catalog?start=${dates.start}&end=${dates.end}`);
  for (const product of products) await page.locator(`[data-add="${product}"]`).click();
  await page.locator("#review-quote").click();
  await page.locator("#submit-quote").click();
  const link = page.locator("#view-submitted");
  await expect(link).toBeVisible();
  const reference = Number((await link.textContent())!.match(/#(\d+)/)![1]);
  await page.keyboard.press("Escape");
  return reference;
}

/** Coordinator: open a requested rental and issue the quote at the prefilled catalog rates. */
export async function issueQuote(page: Page, rentalId: number) {
  await page.goto(`/staff/rentals/${rentalId}`);
  await page.locator('[data-action="issue-quote"]').click();
  await expect(page.locator("#flash")).toContainText("Quote issued");
}

/** Customer: accept a quote; returns the feedback text. */
export async function acceptQuote(page: Page, rentalId: number) {
  await page.goto(`/requests/${rentalId}`);
  await page.locator('[data-action="accept-quote"]').click();
  return (await page.locator("#flash").textContent())!;
}

export async function rentalStatus(rentalId: number) {
  const [row] = await query<{ status: string }>("SELECT status FROM rentals WHERE id = $1", [rentalId]);
  return row?.status;
}

export async function heldTags(rentalId: number) {
  const rows = await query<{ unit_tag: string }>(
    "SELECT unit_tag FROM rental_assignments WHERE rental_id = $1 AND holds_inventory ORDER BY unit_tag",
    [rentalId],
  );
  return rows.map((row) => row.unit_tag);
}

export async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  // Tables sit in scrollable wrappers; on a phone they should still fit without sideways scrolling.
  const clippedTables = await page.evaluate(() =>
    [...document.querySelectorAll("main table")]
      .filter((table) => table.checkVisibility() && table.parentElement!.scrollWidth > table.parentElement!.clientWidth + 1)
      .map((table) => table.getAttribute("aria-label") ?? table.closest("section")?.getAttribute("aria-label") ?? "table"),
  );
  expect(clippedTables).toEqual([]);
}
