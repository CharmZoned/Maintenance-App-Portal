import { mkdir } from "node:fs/promises";
import path from "node:path";
import { test, expect } from "@playwright/test";

const before = process.env.MOBILE_CAPTURE_BASELINE === "1";
const roles = ["admin", "landlord", "tenant", "maintenance"] as const;
const widths = [320, 375, 390, 430, 1440];

// These captures use local demo data and deliberately block external requests.
// The shared smoke suite also runs against staging; leave that to its existing specs.
const targetHost = new URL(process.env.SMOKE_BASE_URL || "http://127.0.0.1").hostname;
test.skip(!["localhost", "127.0.0.1"].includes(targetHost), "Mobile captures require the local demo emulator");

test.beforeEach(async ({ page }) => {
  await page.route(url => /^https?:/.test(url.protocol) && !["localhost", "127.0.0.1"].includes(url.hostname), route => route.abort());
});

for (const role of roles) {
  test(`${role}: mobile hierarchy, disclosure, destinations and viewport captures`, async ({ page }) => {
    test.setTimeout(90_000);
    const errors: string[] = [];
    page.on("pageerror", error => { errors.push(error.message); console.error(error.message); });
    const folder = path.resolve(`tests/.results/mobile-${before ? "before" : "after"}`);
    await mkdir(folder, { recursive: true });
    for (const width of widths) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 667 });
      await page.goto(`/login?as=${role}`);
      await expect(page.getByRole("heading", { name: role === "tenant" ? "Rent & payments" : role === "maintenance" ? /^Upcoming/ : /^Needs your attention/ }).first()).toBeVisible();
      await page.waitForLoadState("networkidle");
      await page.screenshot({ path: path.join(folder, `${role}-${width}.png`) });
      if (before || width === 1440) continue;
      const kpis = page.locator("[data-compact-kpis]");
      // One compact KPI grid immediately below the intro.
      await expect(kpis).toBeVisible();
      await expect(kpis.locator(":scope > li")).toHaveCount(role === "tenant" ? 2 : role === "maintenance" ? 3 : 4);
      await expect(page.getByText(/^Updated (just now|\d+ (min|h) ago|yesterday|[A-Z][a-z]{2,} \d{1,2})$/).first()).toBeVisible();
      const firstAction = page.getByRole("heading", { name: role === "tenant" ? "Rent & payments" : role === "maintenance" ? /^To handle/ : /^Needs your attention/ }).first();
      const box = await firstAction.boundingBox();
      if (width === 375) {
        expect(box, "first action header exists").not.toBeNull();
        expect(box!.y + box!.height, "first action header is visible at 375×667 with ribbon").toBeLessThan(667);
        // Navigation is the menu button at the top, never a bar along the bottom.
        await expect(page.getByRole("button", { name: /^Open navigation menu/ })).toBeVisible();
        // Role queries skip hidden elements: the desktop rail is in the DOM but not shown.
        await expect(page.getByRole("navigation", { name: "Primary" })).toHaveCount(0);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
    if (!before) {
      await page.setViewportSize({ width: 375, height: 667 });
      await page.goto(`/login?as=${role}`);
      await expect(page.getByText(/^Updated (just now|\d+ (min|h) ago|yesterday|[A-Z][a-z]{2,} \d{1,2})$/).first()).toBeVisible();
      const sectionName = role === "tenant" ? /^Your home/ : role === "maintenance" ? /^Upcoming/ : /^Needs your attention/;
      const toggle = page.getByRole("button", { name: sectionName }).and(page.locator("[aria-expanded]")).first();
      await toggle.scrollIntoViewIfNeeded();
      const wasOpen = await toggle.getAttribute("aria-expanded");
      await toggle.focus();
      await page.keyboard.press("Enter");
      await expect(toggle).toHaveAttribute("aria-expanded", wasOpen === "true" ? "false" : "true");
      const id = await toggle.getAttribute("aria-controls");
      await expect(page.locator(`[id="${id}"]`)).toBeVisible({ visible: wasOpen !== "true" });
      await page.reload();
      await expect(page.getByRole("button", { name: sectionName }).and(page.locator("[aria-expanded]")).first()).toHaveAttribute("aria-expanded", wasOpen === "true" ? "false" : "true");
      // Large text must retain the viewport width and usable disclosure controls.
      await page.addStyleTag({ content: "html { font-size: 32px !important; }" });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: path.join(folder, `${role}-large-text.png`) });
      await page.reload();
      await expect(page.locator("[data-compact-kpis]")).toBeVisible();
      const destinations = await page.locator("[data-compact-kpis] a").evaluateAll(links => links.map(link => link.getAttribute("href")!));
      for (const href of destinations) {
        await page.locator(`[data-compact-kpis] a[href="${href}"]`).click();
        await expect.poll(() => new URL(page.url()).pathname + new URL(page.url()).search).toBe(href);
        await page.goBack();
        await expect(page.locator("[data-compact-kpis]")).toBeVisible();
      }
      if (role !== "admin") {
        // Phone menu: a dropdown from the header sized to the role's pages (not a
        // full-height panel); navigates and closes.
        const menuButton = page.getByRole("button", { name: /^Open navigation menu/ });
        await menuButton.click();
        const menu = page.getByRole("menu", { name: "Navigation" });
        await expect(menu).toBeVisible();
        const box = (await menu.boundingBox())!;
        expect(box.height).toBeLessThan(375);
        expect(box.width).toBeLessThan(300);
        await page.waitForTimeout(300); // let the open animation finish for the capture
        await page.screenshot({ path: path.join(folder, `${role}-menu.png`) });
        await menu.getByRole("menuitem", { name: /^Messages/ }).click();
        await expect(menu).toHaveCount(0);
        await expect.poll(() => new URL(page.url()).pathname).toBe("/messages");
        await page.goBack();
        await expect(page.locator("[data-compact-kpis]")).toBeVisible();
        await menuButton.click();
        await expect(menu).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(menu).toHaveCount(0);
        await expect(menuButton).toBeFocused();
        // Rotating past md while it's open closes it: the rail takes over and the
        // page is usable (the menu is modal, so a stale one would block it).
        await menuButton.click();
        await expect(menu).toBeVisible();
        await page.setViewportSize({ width: 1024, height: 667 });
        await expect(menu).toHaveCount(0);
        await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: /^Messages/ }).click();
        await expect.poll(() => new URL(page.url()).pathname).toBe("/messages");
        await page.setViewportSize({ width: 375, height: 667 });
        await page.goBack();
        await expect(page.locator("[data-compact-kpis]")).toBeVisible();
      }
      if (role === "maintenance") {
        const tiles = page.locator("[data-compact-kpis] button");
        for (let i = 0; i < 3; i++) {
          const name = ["To handle", "Upcoming", "On hold"][i];
          await tiles.nth(i).click();
          await expect(page.locator("button[aria-expanded]").filter({ hasText: name }).first()).toHaveAttribute("aria-expanded", "true");
        }
      }
    }
    expect(errors).toEqual([]);
  });
}
