import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ViewerScopeProvider } from "@/hooks/use-viewer-scope";
import { ShellChromeProvider } from "@/components/chrome/shell-chrome-context";
import { AppContext } from "@/context";
import type { AppStateValue } from "@/hooks/use-app-state";
import { workOrderThreadTitle } from "@/lib/messages";
import { formatMoney } from "@/lib/utils";
import type { Lease, Property, PropertyDocument, RentCharge, Unit, WorkOrder } from "@/types";
import {
  LandlordHomePage,
  MobileReadyHome,
  ReadyHome,
  buildReadyHome,
  greetingTitle,
  portfolioSubtitle,
} from "./landlord-home-page";

const now = new Date(2026, 10, 16, 9, 30);
const monthYear = now.toLocaleDateString(undefined, { month: "long", year: "numeric" });
const month = now.toLocaleDateString(undefined, { month: "long" });

const media = vi.hoisted(() => ({ phone: false }));
vi.mock("@/hooks/use-media-query", () => ({ useMediaQuery: () => media.phone }));
afterEach(() => { media.phone = false; });

function property(partial: Partial<Property> & Pick<Property, "id" | "name">): Property {
  return {
    type: "multi_family",
    address: "12 Maple Street",
    city: "Town",
    state: null,
    zip: null,
    year_built: null,
    notes: null,
    color: "#355",
    landlord_id: 1,
    created_at: "2026-01-01T00:00:00Z",
    unit_count: 2,
    occupied_count: 2,
    ...partial,
  };
}

function unit(partial: Partial<Unit> & Pick<Unit, "id" | "property_id" | "name" | "status">): Unit {
  return {
    bedrooms: 1,
    bathrooms: 1,
    sqft: null,
    market_rent: 900,
    readiness_status: "ready",
    notes: null,
    created_at: "2026-01-01T00:00:00Z",
    ...partial,
  };
}

function charge(partial: Partial<RentCharge> & Pick<RentCharge, "id" | "status" | "amount" | "amount_paid">): RentCharge {
  return {
    lease_id: 1,
    period: "2026-11",
    due_date: "2026-11-01",
    notes: null,
    created_at: "2026-11-01T00:00:00Z",
    property_id: 1,
    ...partial,
  };
}

function lease(partial: Partial<Lease> & Pick<Lease, "id" | "end_date">): Lease {
  return {
    unit_id: 1,
    primary_tenant_id: 1,
    start_date: "2025-12-15",
    monthly_rent: 900,
    deposit: 900,
    rent_due_day: 1,
    late_fee: 0,
    status: "active",
    notes: null,
    created_at: "2025-12-01T00:00:00Z",
    property_id: 1,
    ...partial,
  };
}

function order(partial: Partial<WorkOrder> & Pick<WorkOrder, "id" | "title" | "status" | "created_at">): WorkOrder {
  return {
    property_id: 1,
    unit_id: null,
    tenant_id: null,
    vendor_id: null,
    description: null,
    category: "General repair",
    priority: "normal",
    permission_to_enter: false,
    scheduled_at: null,
    completed_at: null,
    worker_price: null,
    landlord_price: null,
    notes: null,
    ...partial,
  };
}

function documentRow(
  partial: Partial<PropertyDocument> & Pick<PropertyDocument, "id" | "title" | "created_at">,
): PropertyDocument {
  return {
    property_id: 2,
    unit_id: null,
    file_name: "report.pdf",
    content_type: "application/pdf",
    byte_size: 1200,
    storage_path: "docs/report.pdf",
    visibility: "landlord",
    uploaded_by_role: "admin",
    notes: null,
    ...partial,
  };
}

const maple = property({ id: 1, name: "Maple Court" });
const birch = property({
  id: 2,
  name: "Birch House",
  address: "4 Birch Lane",
  unit_count: 2,
  occupied_count: 1,
});

function renderReady(model: ReturnType<typeof buildReadyHome>) {
  return renderToStaticMarkup(
    createElement(ReadyHome, {
      model,
      navigate: () => undefined,
      onDownload: () => undefined,
      downloadingId: null,
      onRetry: () => undefined,
    }),
  );
}

/**
 * The page reads the real clock (`new Date()`), so pin it to `now` while rendering.
 * Without this the month in the subtitle follows today's date and the
 * `monthYear` assertions fail once the calendar leaves November 2026.
 */
function renderPage(state: Partial<AppStateValue>, search = "") {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  try {
    return renderPageAtCurrentTime(state, search);
  } finally {
    vi.useRealTimers();
  }
}

function renderPageAtCurrentTime(state: Partial<AppStateValue>, search = "") {
  return renderToStaticMarkup(
    createElement(AppContext.Provider, {
      value: state as AppStateValue,
      children: createElement(ShellChromeProvider, {
        value: {
          email: "lena@example.com",
          role: "landlord",
          displayName: "Lena Owner",
          onSignOut: () => undefined,
        },
        children: createElement(LandlordHomePage, { navigate: () => undefined, search }),
      }),
    }),
  );
}

function visibleText(html: string): string {
  return html.replace(/&#x27;|&#39;|&apos;/g, "'");
}

describe("landlord home copy", () => {
  it("greets by time of day and falls back when the name is missing", () => {
    expect(greetingTitle(new Date(2026, 10, 16, 9), "Lena")).toBe("Good morning, Lena.");
    expect(greetingTitle(new Date(2026, 10, 16, 14), "Lena")).toBe("Good afternoon, Lena.");
    expect(greetingTitle(new Date(2026, 10, 16, 19), "Lena")).toBe("Good evening, Lena.");
    expect(greetingTitle(new Date(2026, 10, 16, 9), null)).toBe("Good morning.");
    expect(greetingTitle(new Date(2026, 10, 16, 9), "  ")).toBe("Good morning.");
  });

  it("builds the portfolio subtitle for ready, empty, and error", () => {
    expect(portfolioSubtitle("ready", { properties: 2, units: 5 }, now)).toBe(
      `2 properties · 5 units · ${monthYear}`,
    );
    expect(portfolioSubtitle("ready", { properties: 1, units: 1 }, now)).toBe(
      `1 property · 1 unit · ${monthYear}`,
    );
    expect(portfolioSubtitle("empty", { properties: 0, units: 0 }, now)).toBe(
      `No properties linked yet · ${monthYear}`,
    );
    expect(portfolioSubtitle("error", { properties: 0, units: 0 }, now)).toBe(monthYear);
  });
});

describe("buildReadyHome", () => {
  it("ranks attention by urgency and keeps the five most urgent", () => {
    const model = buildReadyHome({
      now,
      name: "Lena",
      properties: [maple, birch],
      orders: [
        order({
          id: 995,
          title: "Boiler",
          status: "on_hold",
          created_at: "2026-11-10T12:00:00",
          request_number: "MR-000995",
          property_id: 2,
          property_name: "Birch House",
          hold_reason: "waiting for part",
          next_follow_up_date: "2026-11-20",
        }),
        order({
          id: 1,
          title: "Closed tap",
          status: "closed",
          created_at: "2026-11-02T12:00:00",
          property_id: 99,
          property_name: "Someone else",
        }),
      ],
      charges: [
        charge({
          id: 10,
          status: "overdue",
          amount: 725,
          amount_paid: 0,
          due_date: "2026-11-01",
          unit_name: "1B",
          property_name: "Maple Court",
          tenant_first_name: "Raj",
          tenant_last_name: "Patel",
        }),
        charge({
          id: 11,
          status: "open",
          amount: 400,
          amount_paid: 0,
          due_date: "2026-11-15",
          unit_name: "2A",
          property_name: "Maple Court",
        }),
        charge({
          id: 99,
          status: "overdue",
          amount: 9999,
          amount_paid: 0,
          property_id: 99,
          property_name: "Someone else",
          unit_name: "9Z",
        }),
      ],
      leases: [
        lease({
          id: 4,
          end_date: "2026-12-15",
          unit_name: "1B",
          property_name: "Maple Court",
          tenant_first_name: "Raj",
          tenant_last_name: "Patel",
        }),
      ],
      units: [
        unit({ id: 1, property_id: 1, name: "1B", status: "occupied" }),
        unit({ id: 2, property_id: 2, name: "1", status: "vacant", property_name: "Birch House" }),
        unit({ id: 3, property_id: 2, name: "2", status: "occupied" }),
      ],
      documents: [
        documentRow({
          id: 7,
          title: "Boiler service report.pdf",
          created_at: "2026-11-15T15:00:00",
          property_name: "Birch House",
        }),
      ],
      pending: [{ amount: 250, method: "zelle", propertyId: 1 }],
      marketed: new Map([[2, false]]),
    });

    expect(model.attention.map((item) => item.id)).toEqual([
      "rent-10",
      "rent-11",
      "lease-4",
      "hold-995",
      "vacant-2",
    ]);
    const late = model.attention[0];
    expect(late.kind).toBe("link");
    if (late.kind === "link") {
      expect(late.title).toBe(`Unit 1B rent 15 days late · ${formatMoney(725)} outstanding`);
      expect(late.context).toBe("Maple Court · Raj Patel · Late 15 days");
      expect(late.href).toBe("/properties/1");
    }
    const hold = model.attention[3];
    if (hold.kind === "link") {
      expect(hold.title).toContain("Boiler on hold · follow-up");
      expect(hold.context).toBe("#MR-000995 · Birch House · waiting for part");
      expect(hold.href).toBe("/maintenance/995");
    }
    const vacant = model.attention[4];
    if (vacant.kind === "link") {
      expect(vacant.title).toBe("Birch House 1 vacant and not marketed");
      expect(vacant.context).toBe("Vacant · Ready");
    }
    expect(model.attentionPartial).toBe(false);
    expect(model.rent.headline).toContain(formatMoney(725 + 400));
    expect(model.rent.pendingLine).toBe(`Awaiting verification ${formatMoney(250)} · Zelle`);
    expect(model.maintenance.countLine).toBe("1 open · 1 on hold");
    expect(model.maintenance.rows[0]?.title).toBe("#MR-000995 Boiler · Birch House");
    expect(model.maintenance.rows[0]?.href).toBe("/maintenance/995");
  });

  it("describes an all-clear month without inventing a verification queue", () => {
    const model = buildReadyHome({
      now,
      name: "Lena",
      properties: [property({ id: 1, name: "Maple Court", unit_count: 3, occupied_count: 2 })],
      orders: [],
      charges: [
        charge({ id: 1, status: "paid", amount: 1450, amount_paid: 1450, due_date: "2026-11-01" }),
        charge({ id: 2, status: "paid", amount: 1450, amount_paid: 1450, due_date: "2026-11-01", unit_id: 2 }),
        charge({ id: 3, status: "waived", amount: 500, amount_paid: 0, due_date: "2026-11-01" }),
      ],
      leases: [lease({ id: 1, end_date: "2027-11-01", status: "active" })],
      units: [
        unit({ id: 1, property_id: 1, name: "1A", status: "occupied" }),
        unit({ id: 2, property_id: 1, name: "1B", status: "occupied" }),
        unit({ id: 3, property_id: 1, name: "1C", status: "occupied" }),
      ],
      documents: [],
      pending: [],
      marketed: new Map(),
    });

    expect(model.attention).toEqual([]);
    expect(model.rent.title).toBe(`Rent · ${month}`);
    expect(model.rent.headline).toBe(`All ${formatMoney(2900)} collected`);
    expect(model.rent.percent).toBe(100);
    expect(model.rent.caption).toBe("Nothing outstanding");
    expect(model.rent.pendingLine).toBe("No payments awaiting verification");
    expect(model.rent.badges.map((badge) => badge.label)).toEqual(["Paid 2", "Vacant 1"]);
    expect(model.kpis.find((tile) => tile.id === "occupancy")?.value).toBe("67%");

    const html = visibleText(renderReady(model));
    expect(html).toContain("Nothing needs you right now.");
    expect(html).toContain("Urgent repairs, late rent, leases ending soon and anything waiting on you will show up here.");
    expect(html).toContain("All clear");
    expect(html).toContain("No payments awaiting verification");
    expect(html).toContain("View rent roll");
    expect(html).toContain("Office phone:");
    expect(html).toContain("To be confirmed");
    expect(html).not.toContain("Document shared");
  });

  it("hides the verification line when that read fails and says the list is partial", () => {
    const model = buildReadyHome({
      now,
      name: "Lena",
      properties: [maple],
      orders: null,
      charges: null,
      leases: [],
      units: [],
      documents: [],
      pending: null,
      marketed: null,
    });
    expect(model.attentionPartial).toBe(true);
    expect(model.rent.unavailable).toBe(true);
    expect(model.rent.pendingLine).toBeNull();
    expect(model.kpis.find((tile) => tile.id === "requests")?.value).toBe("—");
    const html = visibleText(renderReady(model));
    expect(html).toContain("Some of this list couldn't be loaded.");
    expect(html).toContain("Rent totals couldn't be loaded.");
    expect(html).not.toContain("No payments awaiting verification");
    expect(html).not.toContain("Awaiting verification");
  });

  it("prefixes a new office document and keeps it off the list when it is the least urgent", () => {
    const onlyDoc = buildReadyHome({
      now,
      name: null,
      properties: [birch],
      orders: [],
      charges: [],
      leases: [],
      units: [unit({ id: 2, property_id: 2, name: "1", status: "occupied" })],
      documents: [
        documentRow({
          id: 7,
          title: "Boiler service report.pdf",
          created_at: "2026-11-15T15:00:00",
          property_name: "Birch House",
        }),
      ],
      pending: [],
      marketed: null,
    });
    const doc = onlyDoc.attention[0];
    expect(doc?.kind).toBe("document");
    if (doc?.kind === "document") {
      expect(doc.model.title).toBe("New document from Landlord Gopher · Boiler service report.pdf");
    }
    expect(
      onlyDoc.activity.days.flatMap((day) => day.items).some((item) => item.event.includes("Boiler service report.pdf")),
    ).toBe(true);
  });
});

describe("landlord home rent card adds up in cents (D8)", () => {
  it("sums many small charges and pending payments exactly", () => {
    const charges = Array.from({ length: 1000 }, (_, i) =>
      charge({ id: 100 + i, status: "paid", amount: 0.1, amount_paid: 0.1, due_date: "2026-11-01" }),
    );
    charges.push(charge({ id: 2, status: "partial", amount: 0.3, amount_paid: 0.1, due_date: "2026-11-20", unit_id: 2 }));
    const model = buildReadyHome({
      now,
      name: "Lena",
      properties: [property({ id: 1, name: "Maple Court", unit_count: 2, occupied_count: 2 })],
      orders: [],
      charges,
      leases: [],
      units: [
        unit({ id: 1, property_id: 1, name: "1A", status: "occupied" }),
        unit({ id: 2, property_id: 1, name: "1B", status: "occupied" }),
      ],
      documents: [],
      pending: [
        { amount: 0.1, method: "zelle", propertyId: 1 },
        { amount: 0.2, method: "zelle", propertyId: 1 },
      ],
      marketed: new Map(),
    });
    expect(model.rent.headline).toBe("$100.10 of $100.30 collected");
    expect(model.rent.caption).toBe("$0.20 outstanding");
    expect(model.rent.pendingLine).toBe("Awaiting verification $0.30 · Zelle");
  });
});

describe("LandlordHomePage states", () => {
  it.each([
    { loading: true, error: null, properties: [] },
    { loading: false, error: null, properties: [maple] },
  ])("keeps the mobile activity frame while portfolio or activity data is loading: %j", (state) => {
    media.phone = true;
    const html = renderPage(state, "?section=activity");
    expect(html).toContain('aria-label="Loading recent activity"');
    expect(html).toMatch(/<h1[^>]*>Recent activity<\/h1>/);
    expect(html).toMatch(/<a[^>]*href="\/home"[^>]*>Back to Home<\/a>/);
    expect(html).not.toContain('aria-label="Loading home"');
    expect(html).not.toContain('md:grid-cols-4');
    expect(html).not.toContain('data-compact-kpis');
  });

  it("keeps the desktop loading home for an activity query", () => {
    const html = renderPage({ loading: true, properties: [] }, "?section=activity");
    expect(html).toContain('aria-label="Loading home"');
    expect(html).not.toContain('aria-label="Loading recent activity"');
  });

  it("shows the loading skeleton before the portfolio arrives", () => {
    const html = visibleText(renderPage({ loading: true, error: null, properties: [] }));
    expect(html).toContain("Loading home");
    expect(html).toContain("Good ");
    expect(html).toContain("Lena");
    expect(html).toContain("Message Landlord Gopher");
    expect(html).not.toContain("Report an issue");
  });

  it("does not greet the owner by a role-word email while their name loads", () => {
    const html = visibleText(
      renderToStaticMarkup(
        createElement(AppContext.Provider, {
          value: { loading: true, error: null, properties: [] } as unknown as AppStateValue,
          children: createElement(ShellChromeProvider, {
            value: { email: "landlord@example.com", role: "landlord", displayName: null, onSignOut: () => undefined },
            children: createElement(LandlordHomePage, { navigate: () => undefined }),
          }),
        }),
      ),
    );
    expect(html).not.toContain(", Landlord.");
    expect(html).toMatch(/Good (morning|afternoon|evening)\./);
  });

  it("shows the portfolio error copy and a retry", () => {
    const html = visibleText(renderPage({ loading: false, error: "offline", properties: [] }));
    expect(html).toContain(
      "We couldn't load your portfolio. Check your connection and try again. If it keeps happening, message Landlord Gopher.",
    );
    expect(html).toContain("Retry");
    expect(html).toContain(monthYear);
    expect(html).not.toContain("No properties are linked");
  });

  it("shows the empty portfolio copy without a report action", () => {
    const html = visibleText(renderPage({ loading: false, error: null, properties: [] }));
    expect(html).toContain("No properties are linked to your account yet.");
    expect(html).toContain(
      "Landlord Gopher links your properties once your management agreement is set up. Message us and we'll get you connected.",
    );
    expect(html).toContain(`No properties linked yet · ${monthYear}`);
    expect(html).not.toContain("Report an issue");
  });
});

describe("landlord home review fixes", () => {
  it("shows office + request threads with the shared unread count, rolled onto properties", () => {
    const boiler = order({
      id: 4,
      title: "Boiler",
      status: "open" as const,
      created_at: "2026-11-04T08:00:00",
      property_id: 1,
      request_number: "MR-000004",
    });
    const base = {
      now,
      name: "Lena",
      properties: [maple],
      orders: [boiler],
      charges: [],
      leases: [],
      units: [],
      documents: [],
      pending: [],
      marketed: null,
      userId: "u-lena",
    };
    const unread = buildReadyHome({
      ...base,
      inbox: [
        {
          key: "office:u-lena",
          kind: "office",
          threadUserId: "u-lena",
          last: {
            at: "2026-11-16T08:00:00Z",
            body: "It was $120.",
            authorRole: "admin",
            authorUserId: "u-admin",
            authorTenantId: null,
            authorStaffId: null,
          },
          unread: true,
        },
        {
          key: "wo:4",
          kind: "request",
          requestId: 4,
          last: {
            at: "2026-11-16T09:00:00Z",
            body: "The drip is worse.",
            authorRole: "tenant",
            authorUserId: "u-tina",
            authorTenantId: 1,
            authorStaffId: null,
          },
          unread: true,
        },
      ],
    });
    expect(unread.messages.unavailable).toBe(false);
    expect(unread.messages.unread).toBe(2);
    expect(unread.messages.threads).toMatchObject([
      {
        id: "wo:4",
        name: workOrderThreadTitle(boiler),
        icon: "wrench",
        unread: true,
      },
      {
        id: "office:u-lena",
        name: "Landlord Gopher office",
        preview: "Landlord Gopher: It was $120.",
        icon: "user",
        unread: true,
      },
    ]);
    expect(unread.messages.threads[0]?.name).toBe("MR-000004 · Boiler");
    // Unread request threads roll up onto the owning property card.
    expect(unread.properties).toMatchObject([{ id: 1, unread: 1 }]);

    const empty = buildReadyHome({ ...base, inbox: [] });
    expect(empty.messages.unread).toBe(0);
    // Open silent requests still list (same as Messages), with the work-order title.
    expect(empty.messages.threads).toMatchObject([
      { id: "office:u-lena", time: "", icon: "user", unread: false },
      { id: "wo:4", name: workOrderThreadTitle(boiler), icon: "wrench", unread: false },
    ]);
    expect(empty.properties.every((property) => property.unread === 0)).toBe(true);
  });

  it("treats a failed request load as unavailable instead of an empty inbox", () => {
    const model = buildReadyHome({
      now,
      name: "Lena",
      properties: [maple],
      orders: null,
      charges: [],
      leases: [],
      units: [],
      documents: [],
      pending: [],
      marketed: null,
    });

    expect(model.messages.unavailable).toBe(true);
    expect(model.messages.threads).toEqual([]);
    expect(model.messages.unread).toBe(0);
    expect(model.activity.unavailable).toBe(true);
    expect(model.activity.days).toEqual([]);
    expect(model.maintenance.unavailable).toBe(true);

    const html = visibleText(renderReady(model));
    expect(html).toContain("Messages couldn't be loaded.");
    expect(html).toContain("Recent activity couldn't be loaded.");
    expect(html).not.toContain("No conversations yet.");
    expect(html).not.toContain("Nothing new across your properties.");
    expect(html).not.toContain("All read");
  });

  it("skips zero balances and dates that cannot be counted", () => {
    const model = buildReadyHome({
      now,
      name: "Lena",
      properties: [maple],
      orders: [],
      charges: [
        charge({ id: 1, status: "overdue", amount: 80, amount_paid: 80, due_date: "2026-11-01" }),
        charge({ id: 2, status: "overdue", amount: 40, amount_paid: 0, due_date: "" }),
        charge({ id: 3, status: "open", amount: 40, amount_paid: 0, due_date: "not-a-date" }),
      ],
      leases: [
        lease({ id: 8, end_date: "not-a-date" }),
        lease({ id: 9, end_date: "2026-12-01", unit_name: "1A" }),
      ],
      units: [],
      documents: [],
      pending: [],
      marketed: null,
    });

    const titles = model.attention.flatMap((item) => (item.kind === "link" ? [item.title] : []));
    expect(titles.some((title) => title.includes("NaN"))).toBe(false);
    expect(titles).toContain(`rent overdue · ${formatMoney(40)} outstanding`);
    expect(model.attention.map((item) => item.id)).toEqual(["rent-2", "lease-9"]);
    const overdue = model.attention[0];
    if (overdue.kind === "link") expect(overdue.context).not.toContain("NaN");
  });
});

describe("landlord home: billed spend and urgent requests", () => {
  const base = {
    now,
    name: "Lena",
    properties: [maple],
    charges: [],
    leases: [],
    units: [],
    documents: [],
    pending: [],
    marketed: null,
  };

  it("shows the Billed figure from completed requests, the same as the Maintenance page", () => {
    const model = buildReadyHome({
      ...base,
      orders: [order({ id: 4, title: "Leak", status: "open", created_at: "2026-11-10T08:00:00", landlord_price: 400 })],
      billed: [
        order({ id: 1, title: "Tap", status: "closed", created_at: "2026-11-02T08:00:00", completed_at: "2026-11-12T08:00:00", landlord_price: 120 }),
        order({ id: 2, title: "Fan", status: "closed", created_at: "2026-03-02T08:00:00", completed_at: "2026-03-04T08:00:00", landlord_price: 80 }),
        order({ id: 3, title: "Elsewhere", status: "closed", created_at: "2026-11-02T08:00:00", completed_at: "2026-11-12T08:00:00", landlord_price: 999, property_id: 99 }),
      ],
    });
    expect(model.maintenance.billedLine).toBe(`Billed: ${formatMoney(120)} this month · ${formatMoney(200)} this year`);
    const html = visibleText(renderReady(model));
    expect(html).toContain(`Billed: ${formatMoney(120)} this month`);
    expect(html).not.toContain("Spend isn't on these requests yet.");
  });

  it("says when billed amounts could not be loaded instead of showing zero", () => {
    const model = buildReadyHome({ ...base, orders: [], billed: null });
    expect(model.maintenance.billedLine).toBeNull();
    expect(visibleText(renderReady(model))).toContain("Billed amounts couldn't be loaded.");
  });

  it("puts open Emergency and High requests in Needs your attention, linked to the request", () => {
    const model = buildReadyHome({
      ...base,
      orders: [
        order({ id: 6, title: "Outlet sparks", status: "open", priority: "high", created_at: "2026-11-15T08:00:00", property_name: "Maple Court", unit_name: "2B", request_number: "MR-001006" }),
        order({ id: 7, title: "Gas smell", status: "on_hold", priority: "urgent", created_at: "2026-11-14T08:00:00", property_name: "Maple Court" }),
        order({ id: 8, title: "Done already", status: "closed", priority: "urgent", created_at: "2026-11-14T08:00:00" }),
        order({ id: 9, title: "Squeaky door", status: "open", priority: "normal", created_at: "2026-11-14T08:00:00" }),
      ],
      charges: [charge({ id: 10, status: "overdue", amount: 725, amount_paid: 0, due_date: "2026-11-01", unit_name: "1B" })],
    });
    const links = model.attention.flatMap((item) => (item.kind === "link" ? [item] : []));
    expect(links.map((item) => item.id)).toEqual(["priority-7", "rent-10", "priority-6"]);
    expect(links[0]).toMatchObject({ title: "Emergency · Gas smell", href: "/maintenance/7" });
    expect(links[0].context).toContain("On hold");
    expect(links[2]).toMatchObject({ title: "High priority · Outlet sparks", href: "/maintenance/6" });
    expect(links[2].context).toBe("#MR-001006 · Maple Court · Unit 2B · New");
  });
});

describe("buildReadyHome: v2 pending approvals (FEATURES.maintenanceV2)", () => {
  const approval = {
    approval_id: 77,
    request_id: 1000,
    request_number: "MR-001000",
    title: "Kitchen faucet leaking",
    property_name: "Maple Court",
    unit_name: "1A",
    landlord_price_cents: 24000,
    kind: "initial" as const,
    expires_at: new Date(now.getTime() + 2 * 86_400_000).toISOString(),
    previous_approved_cents: null,
  };
  const base = {
    now,
    name: "Lena",
    properties: [maple],
    orders: [],
    charges: [],
    leases: [],
    units: null,
    documents: [],
    pending: [],
    marketed: null,
  };

  it("a waiting price joins the attention list with the landlord price and links to the request", () => {
    const model = buildReadyHome({ ...base, approvals: [approval] });
    const item = model.attention.find((a) => a.id === "approval-77");
    expect(item).toMatchObject({
      kind: "link",
      title: "Approve repair price · Kitchen faucet leaking",
      href: "/maintenance/1000",
    });
    expect(item && item.kind === "link" ? item.context : "").toContain("Maple Court · Unit 1A · #MR-001000 · Price $240 · Respond by");
  });

  it("re-approvals show the diff; expired ones and the flag-off default add nothing", () => {
    const model = buildReadyHome({
      ...base,
      approvals: [
        { ...approval, approval_id: 78, kind: "change_order", previous_approved_cents: 20000 },
        { ...approval, approval_id: 79, expires_at: new Date(now.getTime() - 1000).toISOString() },
      ],
    });
    const ids = model.attention.map((a) => a.id);
    expect(ids).toContain("approval-78");
    expect(ids).not.toContain("approval-79");
    const item = model.attention.find((a) => a.id === "approval-78");
    expect(item && item.kind === "link" ? item.context : "").toContain("Price changed from $200 to $240");
    expect(buildReadyHome(base).attention.some((a) => a.id.startsWith("approval-"))).toBe(false);
  });
});

describe("landlord mobile home", () => {
  function mobileModel(overrides: Partial<Parameters<typeof buildReadyHome>[0]> = {}) {
    return buildReadyHome({
      now, name: "Lena", properties: [maple], orders: [], charges: [], leases: [],
      units: [], documents: [], pending: [], marketed: null, inbox: [], ...overrides,
    });
  }

  function renderMobile(model: ReturnType<typeof buildReadyHome>, unreadMessages?: number, search = "") {
    return renderToStaticMarkup(createElement(ViewerScopeProvider, {
      value: { userId: "owner-1", role: "landlord", page: "/home", unreadMessages },
      children: createElement(MobileReadyHome, {
        model, search, updatedAt: now.getTime(), navigate: () => undefined,
        onDownload: () => undefined, downloadingId: null, onRetry: () => undefined,
        onReport: () => undefined, onMessage: () => undefined,
      }),
    }));
  }

  it("keeps the full attention count and urgency order independently of desktop and phone previews", () => {
    const model = mobileModel({ orders: Array.from({ length: 8 }, (_, i) => order({
      id: i + 1, title: `Urgent repair ${i + 1}`, status: "open", priority: "urgent",
      created_at: `2026-11-${String(i + 1).padStart(2, "0")}T12:00:00Z`,
    })) });
    expect(model.attention).toHaveLength(5);
    expect(model.attentionAll).toHaveLength(8);
    expect(model.attentionUrgent).toBe(8);
    expect(model.attentionAll[0].id).toBe("priority-8");
    const html = renderMobile(model, 2);
    expect(html).toContain("Show all 8");
    expect(html).toContain("8 urgent");
    const attention = html.slice(html.indexOf('id="owner-attention"'), html.indexOf('id="owner-activity"'));
    expect(attention).toContain("Urgent repair 8");
    expect(attention).toContain("Urgent repair 6");
    expect(attention).not.toContain("Urgent repair 5");
    expect(html).toMatch(/aria-expanded="true"/);
  });

  it("uses the shell unread count and keeps navigation KPIs separate from disclosures", () => {
    const html = renderMobile(mobileModel(), 7);
    const grid = html.match(/<ul[^>]*aria-label="Portfolio"[^>]*>[\s\S]*?<\/ul>/)?.[0] ?? "";
    expect(grid.match(/<li /g)).toHaveLength(4);
    expect(grid).toContain('href="/rent"');
    expect(grid).toContain('href="/properties"');
    expect(grid).toContain('href="/maintenance"');
    expect(grid).toContain('href="/messages"');
    expect(grid).toContain("Unread messages");
    expect(html).toContain("7 unread conversations");
    expect(grid).not.toContain("aria-expanded");
    expect(html).toContain("Report issue");
    expect(html).toContain("Message office");
    expect(html).not.toContain("fixed inset-x-0");
  });

  it("keeps unavailable and partial data visible in closed headers rather than showing all clear", () => {
    const html = visibleText(renderMobile(mobileModel({ orders: null, charges: null, leases: null, documents: null, inbox: null })));
    expect(html).toContain("Partial data");
    const grid = html.match(/<ul[^>]*aria-label="Portfolio"[^>]*>[\s\S]*?<\/ul>/)?.[0] ?? "";
    const rentTile = grid.match(/<a[^>]*href="\/rent"[^>]*>[\s\S]*?<\/a>/)?.[0] ?? "";
    expect(rentTile).toContain("Rent collected");
    expect(rentTile).toContain("Unavailable");
    expect(html).toContain("Unread count unavailable");
    expect(html).not.toContain("Nothing needs you right now");
    expect(html).not.toContain("No unread conversations");
  });

  it("counts only urgent-priority open requests in the mobile urgent chip", () => {
    const model = mobileModel({
      orders: [
        order({ id: 1, title: "Gas smell", status: "open", priority: "urgent", created_at: "2026-11-15T12:00:00Z" }),
        order({ id: 2, title: "Outlet sparks", status: "open", priority: "high", created_at: "2026-11-14T12:00:00Z" }),
        order({ id: 3, title: "Broken lock", status: "open", priority: "high", created_at: "2026-11-13T12:00:00Z" }),
      ],
    });
    expect(model.attentionUrgent).toBe(1);
    const html = renderMobile(model, 0);
    expect(html).toContain("1 urgent");
    expect(html).not.toContain("3 urgent");
  });

  it("keeps activity before collapsed messages and moves secondary cards off mobile Home", () => {
    const model = mobileModel({ properties: Array.from({ length: 5 }, (_, i) => property({ id: i + 1, name: `Property ${i + 1}` })) });
    const html = renderMobile(model, 0);
    expect(html).not.toContain('id="owner-properties"');
    expect(html).not.toContain('id="owner-rent"');
    expect(html).not.toContain('id="owner-maintenance"');
    expect(html.indexOf('id="owner-attention"')).toBeLessThan(html.indexOf('id="owner-activity"'));
    expect(html.indexOf('id="owner-activity"')).toBeLessThan(html.indexOf('id="owner-messages"'));
    const messages = html.slice(html.indexOf('id="owner-messages"'), html.indexOf('id="owner-support"'));
    expect(messages).toContain('aria-expanded="false"');
    expect(messages).toContain('hidden=""');
  });

  it("renders the activity deep link with one heading, an expanded list and a Home link", () => {
    const model = mobileModel({ orders: [order({ id: 17, title: "Activity-only repair", status: "open", created_at: "2026-11-15T12:00:00Z" })] });
    const html = renderMobile(model, 0, "?section=activity");
    expect(html).toMatch(/<h1[^>]*>Recent activity<\/h1>/);
    expect(html.match(/<h[1-6][^>]*>Recent activity<\/h[1-6]>/g)).toHaveLength(1);
    expect(html).toContain('id="owner-activity"');
    expect(html).not.toContain('id="owner-attention"');
    expect(html).not.toContain('aria-expanded');
    expect(html).not.toContain('hidden=""');
    expect(html).toMatch(/<a[^>]*href="\/home"[^>]*>Back to Home<\/a>/);
    const firstEvent = model.activity.days.flatMap(day => day.items)[0].event;
    const escapedEvent = renderToStaticMarkup(createElement("span", null, firstEvent)).slice(6, -7);
    expect(html.split(escapedEvent)).toHaveLength(2);
  });
});
