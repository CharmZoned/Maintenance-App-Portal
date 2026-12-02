/**
 * @vitest-environment happy-dom
 */
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkflowError, workflowApi, type MyOfferRow } from "@/lib/maintenance-workflow";
import { OffersForYou, offerRowModel, sortOfferRows } from "./offers-for-you";
import { NOW, at, cleanup, click, render, text } from "./v2-test-utils";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function row(partial: Partial<MyOfferRow> = {}): MyOfferRow {
  return {
    offer_id: 55,
    request_id: 10,
    request_number: "MR-001000",
    title: "Kitchen faucet leaking",
    category: "Plumbing",
    area_label: "Maple Court, Baltimore",
    worker_amount_cents: 12000,
    status: "open",
    expires_at: at(0, 15),
    priority: "Urgent",
    ...partial,
  };
}

describe("offer rows", () => {
  it("model: area (no tenant), earn amount, priority, expiry", () => {
    expect(offerRowModel(row(), NOW)).toMatchObject({
      context: "#MR-001000 · Maple Court, Baltimore · Plumbing",
      earn: "You'd earn $120",
      open: true,
      chip: { tone: "act", label: "Expires in 5 h" },
      priority: "Emergency",
    });
    expect(offerRowModel(row({ expires_at: at(0, 9) }), NOW).chip).toEqual({ tone: "warn", label: "Expired" });
    expect(offerRowModel(row({ status: "withdrawn" }), NOW)).toMatchObject({ open: false, chip: { label: "Withdrawn" } });
    expect(offerRowModel(row({ priority: "normal" }), NOW).priority).toBeNull();
  });

  it("open first by soonest expiry, then closed", () => {
    const sorted = sortOfferRows(
      [
        row({ offer_id: 1, status: "expired", expires_at: at(-1, 9) }),
        row({ offer_id: 2, expires_at: at(1, 9) }),
        row({ offer_id: 3, expires_at: at(0, 12) }),
      ],
      NOW,
    );
    expect(sorted.map((r) => r.offerId)).toEqual([3, 2, 1]);
  });
});

describe("OffersForYou", () => {
  it("lists offers with a badge for the open ones and opens the request", async () => {
    vi.spyOn(workflowApi, "listMyOffers").mockResolvedValue([row(), row({ offer_id: 56, request_id: 11, status: "accepted" })]);
    const onOpen = vi.fn();
    await render(createElement(OffersForYou, { onOpen, hrefFor: (id: number) => `/maintenance/${id}`, now: NOW }));
    expect(document.querySelector('[aria-label="1 open"]')?.textContent).toBe("1");
    expect(text()).toContain("You'd earn $120");
    expect(text()).toContain("Expires in 5 h");
    expect(text()).toContain("Accepted");
    const link = document.querySelector<HTMLAnchorElement>('a[href="/maintenance/10"]')!;
    link.click();
    expect(onOpen).toHaveBeenCalledWith(10);
  });

  it("empty and error states", async () => {
    vi.spyOn(workflowApi, "listMyOffers").mockResolvedValue([]);
    await render(createElement(OffersForYou, { onOpen: vi.fn(), hrefFor: String, now: NOW }));
    expect(text()).toContain("No offers right now.");
    cleanup();
    const spy = vi
      .spyOn(workflowApi, "listMyOffers")
      .mockRejectedValueOnce(new WorkflowError({ kind: "network", message: "offline" }))
      .mockResolvedValueOnce([row()]);
    await render(createElement(OffersForYou, { onOpen: vi.fn(), hrefFor: String, now: NOW }));
    expect(text()).toContain("We couldn't load your offers.");
    await click("Retry");
    expect(spy).toHaveBeenCalledTimes(2);
    expect(text()).toContain("You'd earn $120");
  });
});
