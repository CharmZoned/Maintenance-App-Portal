import { mkdir } from "node:fs/promises";
import path from "node:path";
import { test, expect } from "@playwright/test";

const targetHost = new URL(process.env.SMOKE_BASE_URL || "http://127.0.0.1").hostname;
test.skip(!["localhost", "127.0.0.1"].includes(targetHost), "Calendar checks require local demo data");
test.beforeEach(async ({ page }) => {
  await page.route(url => /^https?:/.test(url.protocol) && !["localhost", "127.0.0.1"].includes(url.hostname), route => route.abort());
});

test("admin mobile calendar keeps the date picker clear of both arrow buttons", async ({ page }) => {
  const folder = path.resolve("tests/.results/mobile-calendar");
  await mkdir(folder, { recursive: true });
  await page.setViewportSize({ width: 375, height: 900 });
  await page.goto("/login?as=admin");
  const calendar = page.locator("#admin-calendar");
  await expect(calendar).toBeVisible();
  await calendar.locator("h2 button").click();
  const date = calendar.getByLabel("Selected day", { exact: true });
  const today = await date.inputValue();
  const previous = calendar.getByRole("button", { name: "Previous day", exact: true });
  const next = calendar.getByRole("button", { name: "Next day", exact: true });
  for (const width of [320, 375, 390, 430, 767]) {
    await page.setViewportSize({ width, height: 900 });
    for (const fontSize of [16, 32]) {
      const style = await page.addStyleTag({ content: `html { font-size: ${fontSize}px !important; }` });
      const row = date.locator("../..");
      await row.scrollIntoViewIfNeeded();
      const controls = await row.locator("button, input").evaluateAll(nodes => nodes.map(node => {
        const rect = node.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width };
      }));
      expect(controls).toHaveLength(3);
      for (let i = 0; i < controls.length; i++) {
        for (let j = i + 1; j < controls.length; j++) {
          const a = controls[i], b = controls[j];
          const separated = a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
          expect(separated, `controls ${i}/${j} do not overlap at ${width}px / ${fontSize}px text`).toBe(true);
        }
      }
      const bounds = (await row.boundingBox())!;
      expect(controls.every(box => box.left >= bounds.x && box.right <= bounds.x + bounds.width + 1)).toBe(true);
      expect(controls[1].width, "date picker retains room to display the date").toBeGreaterThan(140);
      if (fontSize === 16) {
        expect(controls[1].width).toBeLessThanOrEqual(192);
        expect(controls[1].left - controls[0].right).toBeGreaterThanOrEqual(12);
        expect(controls[2].left - controls[1].right).toBeGreaterThanOrEqual(12);
        expect(Math.abs(controls[0].bottom - controls[2].bottom)).toBeLessThan(1);
        expect(Math.abs(controls[1].bottom - controls[0].bottom)).toBeLessThan(1);
      }
      const pane = page.locator(".lg-admin > .overflow-auto");
      expect(await pane.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      if (width === 375) await row.screenshot({ path: path.join(folder, `controls-${fontSize}.png`) });
      await previous.click();
      await expect(date).not.toHaveValue(today);
      await next.click();
      await expect(date).toHaveValue(today);
      await date.fill("2026-12-15");
      await expect(calendar.locator("h3").first()).toHaveText("Tue 15 Dec");
      await calendar.getByRole("button", { name: "Today", exact: true }).click();
      await expect(date).toHaveValue(today);
      await style.evaluate(node => node.parentNode?.removeChild(node));
    }
  }
  await calendar.getByRole("link", { name: "Open full calendar", exact: true }).click();
  await expect(page).toHaveURL(/\/calendar$/);
  await expect(page.getByRole("heading", { name: "Calendar", exact: true })).toBeVisible();
});
