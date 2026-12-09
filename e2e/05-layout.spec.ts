// Runs after the full workflow without resetting, so pages show real data.
import { expect, test } from "@playwright/test";
import { expectNoHorizontalOverflow, signedIn } from "./helpers";

const MOBILE = { width: 375, height: 812 };

test("product photos render", async ({ page }) => {
  await page.goto("/catalog");
  const images = page.locator("article img");
  await expect(images).toHaveCount(3);
  for (const image of await images.all()) {
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  }
  await page.screenshot({ path: "test-results/screens/desktop-catalog.png" });
});

test("mobile pages have no horizontal overflow", async ({ browser }) => {
  const avery = await signedIn(browser, "avery", MOBILE);
  for (const path of ["/catalog", "/requests", "/requests/1043"]) {
    await avery.goto(path);
    await expect(avery.getByRole("heading", { level: 1 })).toBeVisible();
    await expectNoHorizontalOverflow(avery);
    await avery.screenshot({ path: `test-results/screens/mobile${path.replace(/\//g, "-")}.png`, fullPage: true });
  }
  const sam = await signedIn(browser, "sam", MOBILE);
  for (const path of ["/staff/rentals", "/staff/rentals/1043", "/staff/rentals/1044"]) {
    await sam.goto(path);
    await expect(sam.getByRole("heading", { level: 1 })).toBeVisible();
    await expectNoHorizontalOverflow(sam);
    await sam.screenshot({ path: `test-results/screens/mobile${path.replace(/\//g, "-")}.png`, fullPage: true });
  }
  const page = await browser.newPage({ viewport: MOBILE });
  await page.goto("/sign-in");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sign in");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await page.screenshot({ path: "test-results/screens/mobile-sign-in.png", fullPage: true });
});
