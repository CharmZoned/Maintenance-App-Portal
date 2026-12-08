/**
 * @vitest-environment happy-dom
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppContext } from "@/context";
import type { AppStateValue } from "@/hooks/use-app-state";
import type { Property, Unit, WorkOrder } from "@/types";
import { LandlordReportIssuePage } from "./landlord-report-issue-page";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

function unit(id: number, name: string, tenant: string | null): Unit {
  return {
    id,
    property_id: maple.id,
    name,
    bedrooms: 1,
    bathrooms: 1,
    sqft: null,
    market_rent: 1000,
    status: tenant ? "occupied" : "vacant",
    readiness_status: "ready",
    notes: null,
    created_at: "2026-01-01T00:00:00Z",
    active_tenant_name: tenant,
  } as Unit;
}

const occupied = unit(11, "1A", "Tina Renter");
const vacant = unit(12, "1B", null);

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
    expect(html).toContain("Request Maintenance");
    expect(html).toContain("Maintenance Requests");
    expect(html).toContain("Tell Landlord Gopher what needs fixing");
    expect(html).toContain("Property");
    expect(html).toContain("Where is the issue?");
    expect(html).toContain("Category");
    expect(html).toContain("Title");
    expect(html).toContain("Description");
    expect(html).toContain("Photos");
    expect(html).toContain("Is this an emergency?");
    expect(html).toContain("Submit Maintenance Request");
    expect(html).toContain("What happens next");
    expect(html).toContain("Need to talk it through?");
  });
});

describe("LandlordReportIssuePage submit", () => {
  let host: HTMLDivElement;
  let root: Root;
  let submitLandlordRequest: ReturnType<typeof vi.fn>;
  let uploadMaintenancePhoto: ReturnType<typeof vi.fn>;
  const setNotice = vi.fn();
  const setError = vi.fn();

  const savedRow = { id: 501, request_number: "MR-000501", title: "Leak" } as WorkOrder;

  beforeEach(() => {
    submitLandlordRequest = vi.fn(async () => savedRow);
    uploadMaintenancePhoto = vi.fn(async () => ({ id: 1 }));
    setNotice.mockReset();
    setError.mockReset();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  async function flush() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  async function paint() {
    await act(async () => {
      root.render(
        createElement(
          AppContext.Provider,
          {
            value: {
              properties: [maple],
              listUnits: async () => [occupied, vacant],
              submitLandlordRequest,
              uploadMaintenancePhoto,
              setNotice,
              setError,
            } as never,
          },
          createElement(LandlordReportIssuePage, { search: "?property=1", navigate: () => undefined }),
        ),
      );
    });
    await flush();
  }

  function body(): string {
    return document.body.textContent ?? "";
  }

  function button(name: string): HTMLButtonElement {
    const el = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);
    if (!el) throw new Error(`button "${name}" missing`);
    return el;
  }

  async function click(el: HTMLElement) {
    await act(async () => {
      el.click();
    });
    await flush();
  }

  async function typeInto(selector: string, value: string) {
    const el = document.querySelector(selector) as HTMLInputElement | HTMLTextAreaElement | null;
    if (!el) throw new Error(`${selector} missing`);
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    await act(async () => {
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  async function chooseWhere(title: string) {
    const radio = [...document.querySelectorAll<HTMLInputElement>('input[name="landlord-where"]')].find((input) =>
      input.closest("label")?.textContent?.includes(title),
    );
    if (!radio) throw new Error(`where option "${title}" missing`);
    await click(radio);
  }

  async function chooseCategory(name: string) {
    const trigger = document.getElementById("landlord-category");
    if (!trigger) throw new Error("category select missing");
    await act(async () => {
      trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, cancelable: true }));
      trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    const option = [...document.querySelectorAll('[role="option"]')].find((el) => el.textContent?.trim() === name);
    if (!option) throw new Error(`category "${name}" missing`);
    await act(async () => {
      option.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, cancelable: true }));
      option.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();
  }

  async function addPhoto(name: string) {
    const input = document.querySelector('input[type="file"]') as HTMLInputElement | null;
    if (!input) throw new Error("photo input missing");
    const file = new File(["x"], name, { type: "image/png" });
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    return file;
  }

  async function fillCore() {
    await chooseCategory("Plumbing");
    await typeInto("#landlord-title", "Leak");
    await typeInto("#landlord-description", "Water under the sink");
  }

  async function send() {
    await click(button("Submit Maintenance Request"));
  }

  it("occupied unit: contact the tenant first; emergency note stays Normal priority", async () => {
    await paint();
    await chooseWhere("Unit 1A");
    expect(body()).toContain("Schedule Entry with Tenant");
    await fillCore();
    const yes = [...document.querySelectorAll<HTMLInputElement>('input[name="landlord-emergency"]')].find(
      (input) => input.value === "yes",
    );
    await click(yes!);
    await send();

    expect(submitLandlordRequest).toHaveBeenCalledTimes(1);
    expect(submitLandlordRequest.mock.calls[0][0]).toMatchObject({
      property_id: maple.id,
      unit_id: occupied.id,
      permission_to_enter: false,
      priority: "normal",
    });
    expect(String(submitLandlordRequest.mock.calls[0][0].description)).toContain(
      "feels urgent — admin to set priority",
    );
    expect(body()).toContain("Thanks — we’ve got it.");
  });

  it("occupied unit with the contact box unticked lets workers enter", async () => {
    await paint();
    await chooseWhere("Unit 1A");
    const checkbox = document.querySelector<HTMLInputElement>('input[type="checkbox"]');
    await click(checkbox!);
    await fillCore();
    await send();
    expect(submitLandlordRequest.mock.calls[0][0]).toMatchObject({
      unit_id: occupied.id,
      permission_to_enter: true,
    });
  });

  it("vacant unit: no tenant to contact, so permission_to_enter is true", async () => {
    await paint();
    await chooseWhere("Unit 1B");
    expect(body()).not.toContain("Schedule Entry with Tenant");
    await fillCore();
    await send();
    expect(submitLandlordRequest.mock.calls[0][0]).toMatchObject({
      unit_id: vacant.id,
      permission_to_enter: true,
      priority: "normal",
    });
  });

  it("common area: unit_id null, permission_to_enter true, one location choice", async () => {
    await paint();
    expect(body()).not.toContain("Whole property");
    await chooseWhere("Shared Area");
    await fillCore();
    await send();
    expect(submitLandlordRequest.mock.calls[0][0]).toMatchObject({
      unit_id: null,
      permission_to_enter: true,
      priority: "normal",
    });
  });

  it("photo failure keeps the draft and Try again uploads to the saved request", async () => {
    uploadMaintenancePhoto.mockRejectedValueOnce(new Error("storage down"));
    await paint();
    await chooseWhere("Unit 1B");
    await fillCore();
    const file = await addPhoto("leak.png");
    await send();

    expect(submitLandlordRequest).toHaveBeenCalledTimes(1);
    const submissionId = submitLandlordRequest.mock.calls[0][0].client_submission_id;
    expect(submissionId).toBeTruthy();
    expect(body()).not.toContain("Thanks — we’ve got it.");
    expect(body()).toContain("MR-000501 was submitted, but 1 photo didn’t upload");
    expect(body()).toContain("1 of 5 added");
    expect(setNotice).not.toHaveBeenCalled();

    await click(button("Try again"));

    // No second request: the retry uploads to the row already saved.
    expect(submitLandlordRequest).toHaveBeenCalledTimes(1);
    expect(uploadMaintenancePhoto).toHaveBeenCalledTimes(2);
    expect(uploadMaintenancePhoto.mock.calls[1]).toEqual([savedRow.id, file]);
    expect(body()).toContain("Thanks — we’ve got it.");
    expect(setNotice).toHaveBeenCalledWith(expect.stringContaining("with photos"));
  });

  it("photo failure can continue without photos, still without a second request", async () => {
    uploadMaintenancePhoto.mockRejectedValue(new Error("storage down"));
    await paint();
    await chooseWhere("Shared Area");
    await fillCore();
    await addPhoto("hall.png");
    await send();
    await click(button("Continue without photos"));
    expect(submitLandlordRequest).toHaveBeenCalledTimes(1);
    expect(body()).toContain("Thanks — we’ve got it.");
  });
});
