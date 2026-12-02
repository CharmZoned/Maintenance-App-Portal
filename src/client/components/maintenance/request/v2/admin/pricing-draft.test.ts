import { describe, expect, it } from "vitest";
import { WorkflowError } from "@/lib/maintenance-workflow";
import { describeFailure, fieldError, SUPERSEDED_MESSAGE } from "./admin-action";
import {
  bpsToInput,
  centsToInput,
  compareCosts,
  draftForChangeOrder,
  draftFromVersion,
  emptyDraft,
  isCostUnknown,
  isMaterialIncrease,
  parseDraft,
  parsePercentToBps,
  previewDraft,
  scopeMentionsMoney,
  versionDiff,
  workerChoices,
  type PricingDraft,
} from "./pricing-draft";
import { staff, version } from "./admin-panel.test-kit";

function draft(amount: string, patch: Partial<PricingDraft> = {}): PricingDraft {
  const d = emptyDraft();
  return { ...d, lines: [{ ...d.lines[0], amount }], ...patch };
}

describe("parsePercentToBps", () => {
  it("reads whole and decimal percents as integer bps", () => {
    expect(parsePercentToBps("20")).toBe(2000);
    expect(parsePercentToBps("16.5")).toBe(1650);
    expect(parsePercentToBps("16.67%")).toBe(1667);
    expect(parsePercentToBps("0")).toBe(0);
    expect(parsePercentToBps("100")).toBe(10000);
  });
  it("rejects blank, negative, too many decimals and over 100%", () => {
    for (const bad of ["", "-5", "16.667", "100.01", "abc", "1e2"]) expect(parsePercentToBps(bad)).toBeNull();
  });
  it("round-trips with bpsToInput / centsToInput", () => {
    expect(bpsToInput(1650)).toBe("16.5");
    expect(bpsToInput(2000)).toBe("20");
    expect(centsToInput(24050)).toBe("240.50");
    expect(centsToInput(20000)).toBe("200");
  });
});

describe("previewDraft (plan §11 worked example and flags)", () => {
  it("$200 at 20% → worker $200, landlord $240, profit $40, markup 20%, margin 16.67%", () => {
    const p = previewDraft(parseDraft(draft("200", { markupMode: "percent", percent: "20" }), 1500));
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.workerComp).toBe("$200.00");
    expect(p.price).toBe("$240.00");
    expect(p.profit).toBe("$40.00");
    expect(p.effectiveMarkup).toBe("20%");
    expect(p.margin).toBe("16.67%");
    expect(p.flag).toMatchObject({ code: "in_band", tone: "neutral" });
  });

  it("uses the rule rate in rule mode", () => {
    const p = previewDraft(parseDraft(draft("200"), 1500));
    expect(p.ok && p.price).toBe("$230.00");
  });

  it.each([
    ["rule 15%", { markupMode: "rule" as const }, "in_band", "neutral"],
    ["25% is out of band", { markupMode: "percent" as const, percent: "25" }, "out_of_band", "hint"],
    ["5% is out of band", { markupMode: "percent" as const, percent: "5" }, "out_of_band", "hint"],
    ["40% is above 35", { markupMode: "percent" as const, percent: "40" }, "above_35", "highlight"],
    ["flat $100 on $200 is above 35", { markupMode: "flat" as const, flat: "100" }, "above_35", "highlight"],
    ["override below cost", { override: "150" }, "below_cost", "danger"],
  ])("%s", (_label, patch, code, tone) => {
    const p = previewDraft(parseDraft(draft("200", patch), 1500));
    expect(p.ok && p.flag).toMatchObject({ code, tone });
  });

  it("reports bad amounts and markup instead of a price", () => {
    const parsed = parseDraft(draft("12.345", { markupMode: "percent", percent: "abc" }), 1500);
    expect(parsed.errors["lines[0]"]).toMatch(/amount/);
    expect(parsed.errors.markup).toMatch(/markup/);
    expect(previewDraft(parsed).ok).toBe(false);
  });
});

describe("scopeMentionsMoney", () => {
  it("flags $ and digits only", () => {
    expect(scopeMentionsMoney("Replace the cartridge")).toBe(false);
    expect(scopeMentionsMoney("Costs $40")).toBe(true);
    expect(scopeMentionsMoney("2 hours")).toBe(true);
  });
});

describe("workerChoices", () => {
  it("puts active staff whose trades match first and leaves out inactive staff", () => {
    const c = workerChoices(staff, "Plumbing");
    expect(c.matching.map((s) => s.id)).toEqual([4]);
    expect(c.others.map((s) => s.id)).toEqual([5]);
  });
});

describe("versions", () => {
  it("diffs the compared fields against the previous version", () => {
    const prev = version({ id: 30, version_no: 1 });
    const next = version({ id: 31, version_no: 2, worker_comp_cents: 22000, landlord_price_cents: 26400 });
    expect([...versionDiff(next, prev)].sort()).toEqual(["landlord_price_cents", "worker_comp_cents"]);
    expect(versionDiff(next, undefined).size).toBe(0);
  });
  it("treats a flagless legacy version as cost unknown", () => {
    expect(isCostUnknown(version({ kind: "legacy", markup_flag: null }))).toBe(true);
    expect(isCostUnknown(version({ kind: "legacy" }))).toBe(false);
    expect(isCostUnknown(version())).toBe(false);
  });
  it("prefills a draft from a version, keeping a flat markup and an override", () => {
    const flat = draftFromVersion(version({ markup_source: "custom_flat", markup_cents: 5000 }));
    expect(flat).toMatchObject({ markupMode: "flat", flat: "50" });
    const over = draftFromVersion(version({ is_override: true, landlord_price_cents: 25000, markup_source: "override" }));
    expect(over.override).toBe("250");
  });
  it("applies change-order deltas to labor and materials", () => {
    const d = draftForChangeOrder(version(), 5000, 3000);
    expect(d.lines.map((l) => [l.kind, l.amount])).toEqual([
      ["labor", "250"],
      ["materials", "30"],
    ]);
  });
  it("compares final against approved per kind", () => {
    const rows = compareCosts(version(), version({ lines: [{ kind: "labor", amount_cents: 23000 }] }));
    expect(rows).toEqual([{ kind: "labor", label: "Labor", approvedCents: 20000, finalCents: 23000, varianceCents: 3000 }]);
  });
  it("material: more than max($100, 10%) over approved", () => {
    expect(isMaterialIncrease(34000, 24000)).toBe(false); // +$100 exactly
    expect(isMaterialIncrease(34001, 24000)).toBe(true);
    expect(isMaterialIncrease(220001, 200000)).toBe(true); // 10% of $2000 = $200
    expect(isMaterialIncrease(219000, 200000)).toBe(false);
    expect(isMaterialIncrease(50000, null)).toBe(false);
  });
});

describe("describeFailure", () => {
  const err = (kind: WorkflowError["kind"], field?: string) => new WorkflowError({ kind, message: "server text", field });
  it("maps superseded and invalid transition to the reload state", () => {
    expect(describeFailure(err("superseded"))).toMatchObject({ message: SUPERSEDED_MESSAGE, stale: true });
    expect(describeFailure(err("invalid_transition")).stale).toBe(true);
  });
  it("maps offer_closed to the expired state", () => {
    expect(describeFailure(err("offer_closed"))).toMatchObject({ stale: true, message: expect.stringMatching(/expired/) });
  });
  it("maps forbidden, invalid input with a field, and unknown errors", () => {
    expect(describeFailure(err("forbidden")).message).toBe("You're not allowed to do this.");
    const f = describeFailure(err("invalid_input", "lines[0].amount_cents"));
    expect(fieldError(f, "lines")).toBe("server text");
    expect(fieldError(f, "staffId")).toBeUndefined();
    expect(describeFailure(new Error("boom")).kind).toBe("error");
  });
});
