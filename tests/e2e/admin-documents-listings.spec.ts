/**
 * Admin Documents and Website listings: no developer copy, and no Dashboard
 * control that leads somewhere it can't deliver. Upload works from Quick add;
 * an admin takes a vacant home from draft to live to taken down
 * (docs/ux-ui-plans/Website Listing Publishing.md).
 */
import type { Page } from "@playwright/test";
import { choose, expect, resetWorld, shot, signIn, sql, test, type World } from "./support";

/** A 4×3 PNG: big enough to have a shape, small enough to inline. */
const PHOTO = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAEElEQVR4nGNomLAAjhhwcgCJlhRBlbH/hgAAAABJRU5ErkJggg==",
  "base64",
);

/** Words that only make sense to the people building the portal. */
const DEVELOPER_COPY = /\bPRs?\b|lands? in|later .*screen|isn.t built|not built|\bstub/i;

async function expectNoDeveloperCopy(page: Page) {
  const text = await page.locator("main, body").first().innerText();
  expect(text).not.toMatch(DEVELOPER_COPY);
}

test.describe("Admin documents and website listings", () => {
  let world: World;
  test.beforeAll(async () => {
    world = await resetWorld();
  });

  test("Quick add uploads a document, and the Documents page lists it", async ({ page }, testInfo) => {
    await signIn(page, "admin");
    await page.getByRole("button", { name: "Quick add" }).click();
    const menu = page.getByRole("menu", { name: "Quick add" });
    await expect(menu.getByRole("menuitem", { name: "Upload Document" })).toBeVisible();
    // A listing starts from a vacant unit (Website listings), so Quick add doesn't offer it.
    await expect(menu.getByRole("menuitem", { name: "New listing" })).toHaveCount(0);
    await shot(page, testInfo, "Quick add menu");

    await menu.getByRole("menuitem", { name: "Upload Document" }).click();
    const dialog = page.getByRole("dialog", { name: "Upload document" });
    await choose(page, dialog.getByRole("combobox", { name: "Property" }), world.property.name);
    await dialog.getByLabel("Title").fill("Pest control schedule");
    await dialog.locator("#admin-doc-file").setInputFiles({
      name: "pest-control.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4\n% pest control\n"),
    });
    await choose(page, dialog.getByRole("combobox", { name: "Shared With" }), "Tenant (+ Landlord + Administrators)");
    await dialog.getByRole("button", { name: "Upload", exact: true }).click();
    await expect(dialog).toBeHidden();

    await page.goto("/documents");
    await expect(page.getByRole("heading", { level: 1, name: "Documents" })).toBeVisible();
    await expect(page.getByText("Pest control schedule", { exact: true })).toBeVisible();
    await expect(page.getByText("Tenants, Landlord and Administrators").first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Download Pest control schedule" })).toBeVisible();
    await expectNoDeveloperCopy(page);
    await shot(page, testInfo, "Admin Documents page");
  });

  test("An admin drafts, publishes and takes down a vacant home's listing", async ({ page }, testInfo) => {
    const unit = world.units.b;
    await sql(`update public."Units" set status = 'Vacant' where id = $1`, [unit.id]);
    await signIn(page, "admin");
    await page.goto("/listings");
    await expect(page.getByRole("heading", { level: 1, name: "Rental Listings" })).toBeVisible();
    await expect(page.getByRole("tab", { name: /Vacant to List/ })).toHaveAttribute("aria-selected", "true");
    await expectNoDeveloperCopy(page);
    await shot(page, testInfo, "Vacant to list");

    await page.getByRole("link", { name: new RegExp(`^Create listing: .*${unit.label}`) }).click();
    await expect(page).toHaveURL(new RegExp(`/listings/${unit.id}$`));
    await page.getByLabel("Headline").fill("Bright two bedroom near the park");
    await page.getByLabel("Description").fill("Hardwood floors and big windows, a short walk to the park.");
    await page.getByLabel("Asking rent (per month)").fill("1550");
    await page.locator("#listing-photo-input").setInputFiles({ name: "front.png", mimeType: "image/png", buffer: PHOTO });
    await page.getByLabel("Describe photo 1").fill("Front of the building");
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.getByText(/Draft saved \(version 1\)/)).toBeVisible();
    await shot(page, testInfo, "Listing draft saved");

    await page.getByRole("button", { name: "Publish", exact: true }).click();
    const publish = page.getByRole("dialog", { name: "Publish this listing?" });
    // The asking rent differs from the unit's rent: publishing needs an explicit yes.
    await expect(publish.getByRole("button", { name: "Publish", exact: true })).toBeDisabled();
    await publish.getByRole("checkbox", { name: /Change the unit’s rent to \$1,550/ }).check();
    await publish.getByRole("button", { name: "Publish", exact: true }).click();
    await expect(publish).toBeHidden();
    await expect(page.getByText(/Published\. Bright two bedroom near the park is live/)).toBeVisible();
    const feed = await sql<{ listing_headline: string }>(`select listing_headline from public.website_listings`);
    expect(feed.map((r) => r.listing_headline)).toEqual(["Bright two bedroom near the park"]);

    await page.goto("/listings");
    await page.getByRole("tab", { name: /Live/ }).click();
    await page.getByRole("button", { name: new RegExp(`^Take down: .*${unit.label}`) }).click();
    const takeDown = page.getByRole("dialog", { name: /^Take down/ });
    await takeDown.getByLabel(/reason/i).fill("Lease signed");
    await takeDown.getByRole("button", { name: "Take down", exact: true }).click();
    await expect(takeDown).toBeHidden();
    expect(await sql(`select 1 from public.website_listings`)).toEqual([]);
    await page.getByRole("tab", { name: /Taken Down/ }).click();
    await expect(page.getByText("Lease signed")).toBeVisible();
    await expectNoDeveloperCopy(page);
    await shot(page, testInfo, "Taken down");
  });
});
