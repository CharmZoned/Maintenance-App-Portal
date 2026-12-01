import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CollapsibleSection, ShowAllLink } from "@/components/patterns/collapsible-section";
import { CompactKpiGrid } from "@/components/patterns/compact-kpi-grid";
import { updatedAgoText } from "@/components/patterns/updated-ago";
import { sectionStorageKey } from "@/hooks/use-section-open";

describe("mobile home shared patterns", () => {
  it("renders a collapsible header as one toggle button with aria-expanded/controls", () => {
    const html = renderToStaticMarkup(
      createElement(
        CollapsibleSection,
        {
          page: "test",
          sectionId: "attention",
          title: "Needs your attention",
          count: 7,
          summary: "Top 3 shown",
          status: { tone: "urgent", label: "2 emergency" },
          action: createElement("a", { href: "/x" }, "View all"),
          defaultOpen: false,
          children: createElement("p", null, "Body"),
        },
      ),
    );
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*aria-controls="[^"]+"/);
    expect(html).toContain("2 emergency");
    expect(html).toContain("Top 3 shown");
    // Collapsed body is hidden (out of tab order), and the link is outside the button.
    expect(html).toMatch(/hidden=""[^>]*>.*Body/);
    expect(html).toMatch(/<\/button><\/h2><div[^>]*><a href="\/x">View all<\/a>/);
  });

  it("renders a plain heading and visible body when not collapsible (desktop)", () => {
    const html = renderToStaticMarkup(
      createElement(
        CollapsibleSection,
        {
          page: "test",
          sectionId: "rent",
          title: "Rent",
          defaultOpen: false,
          collapsible: false,
          children: createElement("p", null, "Body"),
        },
      ),
    );
    expect(html).not.toContain("<button");
    expect(html).not.toContain('hidden=""');
  });

  it("marks KPI tiles that leave the page differently from tiles that stay", () => {
    const html = renderToStaticMarkup(
      createElement(CompactKpiGrid, {
        tiles: [
          { id: "a", label: "Open requests", value: "4", href: "/maintenance" },
          { id: "b", label: "To handle", value: "2", onSelect: () => undefined },
          { id: "c", label: "Rent collected", value: "—", detail: "Unavailable", tone: "neutral" },
        ],
      }),
    );
    expect(html).toContain('href="/maintenance"');
    expect(html).toContain("lucide-chevron-right");
    expect(html).toContain("lucide-chevron-down");
    expect(html).toContain("—");
  });

  it("shows the true total on Show all", () => {
    const html = renderToStaticMarkup(createElement(ShowAllLink, { total: 12, href: "/all" }));
    expect(html).toContain("Show all 12");
  });

  it("keys section preferences per user, role and page", () => {
    expect(sectionStorageKey("u1", "admin", "admin-dashboard")).not.toBe(
      sectionStorageKey("u1", "landlord", "admin-dashboard"),
    );
    expect(sectionStorageKey("u1", "admin", "p")).not.toBe(sectionStorageKey("u2", "admin", "p"));
  });

  it("words data freshness", () => {
    const now = new Date("2026-12-01T12:00:00Z");
    expect(updatedAgoText(new Date("2026-12-01T11:59:30Z"), now)).toBe("Updated just now");
    expect(updatedAgoText(new Date("2026-12-01T11:57:00Z"), now)).toBe("Updated 3 min ago");
    expect(updatedAgoText(new Date("2026-12-01T09:00:00Z"), now)).toBe("Updated 3 h ago");
  });
});
