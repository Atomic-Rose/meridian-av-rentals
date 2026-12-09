import { expect, test } from "@playwright/test";
import { query, rentalStatus, resetDatabase, signedIn, submitRequest } from "./helpers";

test.beforeAll(resetDatabase);

test("signed-out visitors are sent to sign in, and wrong passwords are refused", async ({ page }) => {
  await page.goto("/requests/1042");
  await expect(page).toHaveURL(/\/sign-in\?next=%2Frequests%2F1042/);
  await page.getByLabel("Email").fill("avery@harborline.example");
  await page.getByLabel("Password").fill("not-the-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "demo account" })).toContainText("don't match a demo account");
});

test("customers only see their own company's rentals", async ({ browser }) => {
  const avery = await signedIn(browser, "avery");
  await avery.goto("/requests/1042");
  await expect(avery.getByRole("heading", { level: 1 })).toContainText("Request #1042");

  const noor = await signedIn(browser, "noor");
  // A direct link to another company's rental is indistinguishable from a missing one.
  await noor.goto("/requests/1042");
  await expect(noor.getByRole("heading", { level: 1 })).toHaveText("Not found");
  await noor.goto("/requests");
  await expect(noor.getByText("No requests yet for Northwind Studio")).toBeVisible();
  // Staff pages are refused.
  for (const path of ["/staff/rentals", "/staff/rentals/1042"]) {
    await noor.goto(path);
    await expect(noor.getByRole("heading", { level: 1 })).toHaveText("No access");
    await expect(noor.getByText("#1042")).toHaveCount(0);
  }
});

test("a customer replaying a staff action request is refused by the server", async ({ browser }) => {
  const avery = await signedIn(browser, "avery");
  const first = await submitRequest(avery, { start: "2027-01-05", end: "2027-01-06" }, ["mic"]);
  const second = await submitRequest(avery, { start: "2027-01-07", end: "2027-01-08" }, ["mic"]);

  // Record the server action request a coordinator's browser sends to issue a quote.
  const dana = await signedIn(browser, "dana");
  await dana.goto(`/staff/rentals/${first}`);
  const actionRequest = dana.waitForRequest((request) => request.method() === "POST" && Boolean(request.headers()["next-action"]));
  await dana.locator('[data-action="issue-quote"]').click();
  const captured = await actionRequest;
  await expect(dana.locator("#flash")).toContainText("Quote issued");

  // Replay it from the customer's session against their other request, with a $1 rate.
  const noor = await signedIn(browser, "noor");
  const replay = await noor.request.post(captured.url(), {
    headers: {
      "next-action": captured.headers()["next-action"],
      "content-type": captured.headers()["content-type"],
      accept: "text/x-component",
      origin: new URL(captured.url()).origin,
    },
    data: JSON.stringify([second, { mic: "1.00" }]),
  });
  expect(await replay.text()).toContain("Only a coordinator can issue quotes.");
  const asCustomer = await signedIn(browser, "avery");
  const replayAsOwner = await asCustomer.request.post(captured.url(), {
    headers: {
      "next-action": captured.headers()["next-action"],
      "content-type": captured.headers()["content-type"],
      accept: "text/x-component",
      origin: new URL(captured.url()).origin,
    },
    data: JSON.stringify([second, { mic: "1.00" }]),
  });
  expect(await replayAsOwner.text()).toContain("Only a coordinator can issue quotes.");

  expect(await rentalStatus(second)).toBe("requested");
  const [line] = await query<{ quoted_daily_rate_cents: number | null }>(
    "SELECT quoted_daily_rate_cents FROM rental_lines WHERE rental_id = $1",
    [second],
  );
  expect(line.quoted_daily_rate_cents).toBeNull();
});

test("warehouse and coordinator roles only get their own actions", async ({ browser }) => {
  const sam = await signedIn(browser, "sam");
  await sam.goto("/requests");
  await expect(sam.getByRole("heading", { level: 1 })).toHaveText("No access");
  await sam.goto("/staff/rentals/1042");
  await expect(sam.locator('[data-action="record-return"]')).toBeVisible();

  const dana = await signedIn(browser, "dana");
  await dana.goto("/staff/rentals/1042");
  await expect(dana.locator('[data-action="record-return"]')).toHaveCount(0);
  await expect(dana.getByText("Waiting for the warehouse to record the return.")).toBeVisible();
});
