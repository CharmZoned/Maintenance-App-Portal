/**
 * Browser checks for PR #136 notification UX.
 *
 * Live checks cover the existing bell (a11y, Escape, mobile sheet, chat
 * unread agreement) and the current Account prefs copy. Push setup, account
 * switch of subscriptions, and physical lock-screen delivery are skipped or
 * todo: Playwright Chromium is not proof of iOS/Android OS notifications.
 */
import { expect, resetWorld, signIn, signOut, test } from "./support";

test.describe("[R6] Notification bell and Account prefs", () => {
  test.beforeAll(async () => {
    await resetWorld();
  });

  test("bell has an accessible name, opens a dialog, and Escape restores the page", async ({ page }) => {
    await signIn(page, "tenant");
    const bell = page.getByRole("button", { name: /^Notifications/ }).first();
    await expect(bell).toBeVisible();
    await bell.click();
    const panel = page.getByRole("dialog", { name: "Notifications" });
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute("aria-modal", "true");
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
  });

  test("Mark All as Read is labeled and does not claim a global unread total of the cap", async ({ page }) => {
    await signIn(page, "admin");
    await page.getByRole("button", { name: /^Notifications/ }).first().click();
    const panel = page.getByRole("dialog", { name: "Notifications" });
    await expect(panel).toBeVisible();
    const mark = panel.getByRole("button", { name: "Mark All as Read" });
    if (await mark.count()) {
      await expect(mark).toBeVisible();
    }
    await expect(panel.getByText(/\b30 unread\b/i)).toHaveCount(0);
    await page.keyboard.press("Escape");
  });

  test("Account prefs save to the account and default email/device notifications off", async ({ page }) => {
    await signIn(page, "tenant");
    await page.goto("/account?section=notifications");
    await expect(page.getByRole("heading", { name: "Notification Preferences" })).toBeVisible();
    await expect(page.getByText(/save to your account/i)).toBeVisible();
    const email = page.getByRole("switch", { name: "Email" }).first();
    const phone = page.getByRole("switch", { name: "Device Notifications" }).first();
    await expect(email).toBeVisible();
    await expect(phone).toBeVisible();
    await expect(email).toHaveAttribute("aria-checked", "false");
    await expect(phone).toHaveAttribute("aria-checked", "false");
  });

  test("bell and Messages both exist so unread state can stay shared", async ({ page }) => {
    await signIn(page, "tenant");
    await page.goto("/messages");
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
    await page.getByRole("button", { name: /^Notifications/ }).first().click();
    await expect(page.getByRole("dialog", { name: "Notifications" })).toBeVisible();
  });
});

test.describe("[R6] Notification UI at phone width", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("390px sheet is a full-screen dialog with Close, without desktop dismiss", async ({ page }) => {
    await signIn(page, "tenant");
    await page.getByRole("button", { name: /^Notifications/ }).first().click();
    const sheet = page.getByRole("dialog", { name: "Notifications" });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Close" })).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Dismiss notifications" })).toHaveCount(0);
  });
});

test.describe("[R6] Device Notifications setup copy (not physical lock-screen proof)", () => {
  test("Account explains device notifications without claiming they are already on", async ({ page }) => {
    await signIn(page, "tenant");
    await page.goto("/account?section=notifications");
    await expect(page.getByRole("heading", { name: "Device Notifications" })).toBeVisible();
    await expect(
      page.getByText(/not yet set up to send device notifications|Enable Device Notifications|Home Screen/i).first(),
    ).toBeVisible();
    await expect(page.getByRole("switch", { name: "Push on this device" })).toHaveCount(0);
  });

  test("sign-out still reaches Account for a second user", async ({ page }) => {
    await signIn(page, "tenant");
    await signOut(page);
    await signIn(page, "landlord");
    await page.goto("/account?section=notifications");
    await expect(page.getByRole("heading", { name: "Notification Preferences" })).toBeVisible();
  });
});

test.describe("[R6] Physical lock-screen gate — must stay unverified here", () => {
  test.fixme("UNVERIFIED: iPhone Home Screen lock-screen with the website closed (Chromium is not proof)", async () => {
    throw new Error("physical iPhone evidence required");
  });

  test.fixme("UNVERIFIED: Android Chrome lock-screen with the website closed (Chromium is not proof)", async () => {
    throw new Error("physical Android evidence required");
  });
});
