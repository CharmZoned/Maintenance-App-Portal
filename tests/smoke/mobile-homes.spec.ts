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
      const homeReady = role === "tenant" ? page.getByText("Your home", { exact: true }).first()
        : page.getByRole("heading", { name: role === "maintenance" ? /^Upcoming/ : /^Needs your attention/ }).first();
      await expect(homeReady).toBeVisible();
      await page.waitForLoadState("networkidle");
      await page.screenshot({ path: path.join(folder, `${role}-${width}.png`) });
      if (before || width === 1440) continue;
      const kpis = page.locator("[data-compact-kpis]");
      // One compact KPI grid; tenant property details precede it.
      await expect(kpis).toBeVisible();
      await expect(kpis.locator(":scope > li")).toHaveCount(role === "tenant" ? 2 : role === "maintenance" ? 3 : 4);
      await expect(page.getByText(/^Updated (just now|\d+ (min|h) ago|yesterday|[A-Z][a-z]{2,} \d{1,2})$/).first()).toBeVisible();
      const firstAction = role === "tenant" ? page.getByText("Your home", { exact: true }).first() : page.getByRole("heading", { name: role === "maintenance" ? /^To Handle/ : /^Needs your attention/ }).first();
      await expect(firstAction).toBeVisible();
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
      if (role === "admin") {
        const actions = page.getByRole("button", { name: "Request Maintenance", exact: true }).locator("..");
        const group = (await actions.boundingBox())!;
        const buttons = await actions.locator(":scope > button").evaluateAll(nodes => nodes.map(node => {
          const box = node.getBoundingClientRect();
          return { left: box.left, right: box.right, top: box.top };
        }));
        expect(buttons).toHaveLength(2);
        expect(buttons[0].top).toBe(buttons[1].top);
        expect(Math.abs((buttons[0].left + buttons[1].right) / 2 - (group.x + group.width / 2))).toBeLessThan(2);
        const rows = await page.locator("#admin-attention ol > li").evaluateAll(nodes => nodes.map(node => {
          const [text, action] = [...node.children].map(child => child.getBoundingClientRect());
          return { sameRow: action.left >= text.right && action.top < text.bottom && action.bottom > text.top };
        }));
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.every(row => row.sameRow), "attention buttons stay beside their text").toBe(true);
        const largeText = await page.addStyleTag({ content: "html { font-size: 32px !important; }" });
        const pane = page.locator(".lg-admin > .overflow-auto");
        await expect(pane).toHaveCount(1);
        expect(await pane.evaluate(node => node.scrollWidth <= node.clientWidth), `admin pane fits enlarged text at ${width}px`).toBe(true);
        const actionBounds = await actions.evaluate(node => {
          const bounds = node.getBoundingClientRect();
          return [...node.querySelectorAll(":scope > button")].map(button => {
            const box = button.getBoundingClientRect();
            return box.left >= bounds.left && box.right <= bounds.right && button.scrollWidth <= button.clientWidth;
          });
        });
        expect(actionBounds).toEqual([true, true]);
        await largeText.evaluate(node => node.parentNode?.removeChild(node));
      }
      if (role === "landlord") {
        await expect(page.locator("#owner-rent, #owner-maintenance, #owner-properties")).toHaveCount(0);
        await expect(page.locator("#owner-messages button[aria-expanded]").first()).toHaveAttribute("aria-expanded", "false");
        const sections = await page.locator('section[id^="owner-"]').evaluateAll(nodes => nodes.map(node => node.id));
        expect(sections.slice(0, 3)).toEqual(["owner-attention", "owner-activity", "owner-messages"]);
      }
      if (role === "tenant") {
        await expect(page.getByRole("button", { name: /^Your home/ })).toHaveCount(0);
        await expect(page.locator("#tenant-messages")).toBeVisible();
        await expect(page.locator("#tenant-documents")).toBeVisible();
        await expect(page.locator("#tenant-documents")).not.toContainText("Messages");
      }
    }
    if (!before) {
      await page.setViewportSize({ width: 375, height: 667 });
      await page.goto(`/login?as=${role}`);
      await expect(page.getByText(/^Updated (just now|\d+ (min|h) ago|yesterday|[A-Z][a-z]{2,} \d{1,2})$/).first()).toBeVisible();
      const sectionName = role === "tenant" ? /^Documents/ : role === "maintenance" ? /^Upcoming/ : /^Needs your attention/;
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
      if (role === "admin") expect(await page.locator(".lg-admin > .overflow-auto").evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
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
        if (role === "landlord") {
          for (const name of ["Rent Summary", "Recent Activity", "Maintenance Requests", "Properties"]) {
            await expect(menu.getByRole("menuitem", { name, exact: true })).toBeVisible();
          }
          await menu.getByRole("menuitem", { name: "Recent Activity", exact: true }).click();
          await expect(page.getByRole("heading", { level: 1, name: "Recent activity", exact: true })).toBeVisible();
          await expect(page.locator("#owner-activity [hidden]")).toHaveCount(0);
          await expect(page.locator("#owner-attention")).toHaveCount(0);
          await page.reload();
          await expect(page.getByRole("heading", { level: 1, name: "Recent activity", exact: true })).toBeVisible();
          await page.getByRole("link", { name: "Back to Home", exact: true }).click();
          await expect(page.locator("[data-compact-kpis]")).toBeVisible();
          await menuButton.click();
          await menu.getByRole("menuitem", { name: "Rent Summary", exact: true }).click();
          await expect.poll(() => new URL(page.url()).pathname).toBe("/rent");
          await expect(page.getByRole("heading", { name: /Rent/i }).first()).toBeVisible();
          await page.goBack();
          await expect(page.locator("[data-compact-kpis]")).toBeVisible();
          await menuButton.click();
        }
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
          const name = ["To Handle", "Upcoming", "On Hold"][i];
          await tiles.nth(i).click();
          await expect(page.locator("button[aria-expanded]").filter({ hasText: name }).first()).toHaveAttribute("aria-expanded", "true");
        }
      }
    }
    expect(errors).toEqual([]);
  });
}

// Hold real local reads so both loading phases are observable, including reload.
test("landlord activity keeps its own loading frame on direct entry and reload", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto("/login?as=landlord");
  await expect(page.locator("[data-compact-kpis]")).toBeVisible();
  await page.waitForLoadState("networkidle");
  const reads = /\/rest\/v1\/(?:Properties|MaintenanceRequests)(?:\?|$)/;
  for (const reload of [false, true]) {
    let releaseProperties!: () => void;
    let releaseActivity!: () => void;
    const propertiesGate = new Promise<void>(resolve => { releaseProperties = resolve; });
    const activityGate = new Promise<void>(resolve => { releaseActivity = resolve; });
    await page.route(reads, async route => {
      await (new URL(route.request().url()).pathname.endsWith("/Properties") ? propertiesGate : activityGate);
      await route.continue();
    });
    try {
      if (reload) await page.reload();
      else await page.goto("/home?section=activity");
      const loading = page.getByRole("status", { name: "Loading recent activity" });
      await expect(loading).toBeVisible();
      await expect(page.getByRole("heading", { name: "Recent activity", exact: true })).toHaveCount(1);
      await expect(page.getByRole("link", { name: "Back to Home", exact: true })).toBeVisible();
      await expect(page.getByRole("status", { name: "Loading home", exact: true })).toHaveCount(0);
      const propertiesLoaded = page.waitForResponse(response => new URL(response.url()).pathname.endsWith("/rest/v1/Properties"));
      releaseProperties();
      await propertiesLoaded;
      await expect(loading).toBeVisible();
      await expect(page.locator("[data-compact-kpis]")).toHaveCount(0);
      releaseActivity();
      await expect(loading).toHaveCount(0);
      await expect(page.locator("#owner-activity ul")).toBeVisible();
      await expect(page.getByRole("heading", { name: "Recent activity", exact: true })).toHaveCount(1);
      await page.waitForLoadState("networkidle");
    } finally {
      releaseProperties();
      releaseActivity();
      await page.unroute(reads);
    }
  }
});
