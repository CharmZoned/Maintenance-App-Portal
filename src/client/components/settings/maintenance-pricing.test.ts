/**
 * @vitest-environment happy-dom
 */
/**
 * Settings → Maintenance pricing (wave 3 contract §3): lists rules by scope,
 * edits the default (percent text → basis points), adds and removes
 * overrides through the admin RPCs, and falls back to the built-in 15% default.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  choose,
  click,
  fail,
  fakeFinance,
  lastCall,
  mount,
  ok,
  text,
  type,
  type FakeFinance,
  type Mounted,
} from "@/components/finance/finance-test-kit";
import { MaintenancePricingSection, parseDraft, ruleTarget } from "./maintenance-pricing";

let fake: FakeFinance;
let m: Mounted | null = null;

const rule = (partial: Record<string, unknown>) => ({
  id: 1, scope: "default", category: null, landlord_id: null, property_id: null, landlord_name: null, property_name: null,
  markup_bps: 1500, min_bps: 1000, max_bps: 2000, active: true, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z",
  ...partial,
});

beforeEach(() => {
  fake = fakeFinance();
});
afterEach(() => {
  m?.unmount();
  m = null;
});

describe("MaintenancePricingSection", () => {
  it("shows the default and overrides by scope (inactive history hidden)", async () => {
    fake.on("admin_list_markup_rules", () =>
      ok([
        rule({}),
        rule({ id: 2, scope: "category", category: "Plumbing", markup_bps: 2500, min_bps: 2000, max_bps: 3000 }),
        rule({ id: 3, scope: "landlord", landlord_id: 9, landlord_name: "Pat Owner", markup_bps: 1250 }),
        rule({ id: 4, scope: "property", property_id: 5, property_name: "Maple Court", active: false }),
      ]),
    );
    m = await mount(fake, createElement(MaintenancePricingSection));
    expect(text()).toContain("Now 15%, normal band 10%–20%");
    expect(text()).toContain("Plumbing · 25% · band 20%–30%");
    expect(text()).toContain("Pat Owner · 12.5%");
    expect(text()).not.toContain("Maple Court ·");
    expect(document.querySelector<HTMLInputElement>("#pricing-default-markup")!.value).toBe("15");
  });

  it("edits the default in percent and sends basis points", async () => {
    fake.on("admin_list_markup_rules", () => ok([rule({})]));
    fake.on("admin_upsert_markup_rule", () => ok({ rule_id: 7, rule: rule({ id: 7, markup_bps: 1750 }) }));
    m = await mount(fake, createElement(MaintenancePricingSection));
    const save = () => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Save default")!;
    expect(save().disabled).toBe(true); // unchanged
    await type("#pricing-default-markup", "17.5");
    await click("Save default");
    expect(lastCall(fake, "admin_upsert_markup_rule").args).toMatchObject({
      p_scope: "default", p_markup_bps: 1750, p_min_bps: 1000, p_max_bps: 2000, p_category: null, p_landlord_id: null, p_property_id: null,
    });
    expect(text()).toContain("Default markup saved. New prices use it.");
    expect(fake.calls.filter((c) => c.fn === "admin_list_markup_rules")).toHaveLength(2);
  });

  it("falls back to the built-in default when no rule exists, and validates the band", async () => {
    fake.on("admin_list_markup_rules", () => ok([]));
    m = await mount(fake, createElement(MaintenancePricingSection));
    expect(text()).toContain("(built-in default)");
    await type("#pricing-default-min", "25");
    expect(text()).toContain("The band's low end is above its high end.");
    expect(parseDraft({ markup: "101", min: "1", max: "2" })).toEqual({ error: expect.stringMatching(/Markup/) });
    expect(parseDraft({ markup: "15", min: "10", max: "20" })).toEqual({ markupBps: 1500, minBps: 1000, maxBps: 2000 });
  });

  it("adds a category override and removes one; errors show in words", async () => {
    fake.on("admin_list_markup_rules", () => ok([rule({}), rule({ id: 2, scope: "category", category: "Windows", markup_bps: 2000 })]));
    fake.on("admin_upsert_markup_rule", () => ok({ rule_id: 8, rule: rule({ id: 8, scope: "category", category: "Electrical" }) }));
    fake.on("admin_deactivate_markup_rule", () => fail({ code: "42501", message: "This account cannot do this" }, 403));
    m = await mount(fake, createElement(MaintenancePricingSection));
    await choose("#pricing-add-target", "Electrical");
    await type("#pricing-add-markup", "30");
    await click("Save override");
    expect(lastCall(fake, "admin_upsert_markup_rule").args).toMatchObject({ p_scope: "category", p_category: "Electrical", p_markup_bps: 3000 });
    await click("Remove the Windows override");
    expect(lastCall(fake, "admin_deactivate_markup_rule").args).toMatchObject({ p_id: 2 });
    expect(text()).toContain("You're not allowed to do this.");
    expect(ruleTarget(rule({ scope: "property", property_id: 5 }) as never)).toBe("Property #5");
  });
});
