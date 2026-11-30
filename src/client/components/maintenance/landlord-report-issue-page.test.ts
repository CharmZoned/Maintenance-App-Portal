import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AppContext } from "@/context";
import type { AppStateValue } from "@/hooks/use-app-state";
import type { Property } from "@/types";
import { LandlordReportIssuePage } from "./landlord-report-issue-page";

const maple: Property = {
  id: 1,
  name: "Maple Court",
  type: "multi_family",
  address: "12 Maple St",
  city: "Baltimore",
  state: "MD",
  zip: "21201",
  year_built: null,
  notes: null,
  color: "#355",
  landlord_id: 1,
  created_at: "2026-01-01T00:00:00Z",
};

function render(state: Partial<AppStateValue> = {}) {
  return renderToStaticMarkup(
    createElement(AppContext.Provider, {
      value: {
        properties: [maple],
        listUnits: async () => [],
        submitLandlordRequest: async () => {
          throw new Error("not used");
        },
        uploadMaintenancePhoto: async () => {
          throw new Error("not used");
        },
        setNotice: () => undefined,
        setError: () => undefined,
        ...state,
      } as unknown as AppStateValue,
      children: createElement(LandlordReportIssuePage, {
        search: "?property=1",
        navigate: () => undefined,
      }),
    }),
  );
}

describe("LandlordReportIssuePage", () => {
  it("renders the LRI form chrome and fields", () => {
    const html = render();
    expect(html).toContain("Report an issue");
    expect(html).toContain("New request");
    expect(html).toContain("Tell Landlord Gopher what needs fixing");
    expect(html).toContain("Property");
    expect(html).toContain("Where is the issue?");
    expect(html).toContain("Category");
    expect(html).toContain("Title");
    expect(html).toContain("Description");
    expect(html).toContain("Photos");
    expect(html).toContain("Is this an emergency?");
    expect(html).toContain("Send request");
    expect(html).toContain("What happens next");
    expect(html).toContain("Need to talk it through?");
  });
});
