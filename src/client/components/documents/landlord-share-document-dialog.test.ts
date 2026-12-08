/**
 * @vitest-environment happy-dom
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppContext } from "@/context";
import type { Property, PropertyDocument, Unit } from "@/types";
import { LandlordShareDocumentDialog } from "./landlord-share-document-dialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function property(id: number, name: string): Property {
  return {
    id,
    name,
    type: "multi_family",
    address: null,
    city: null,
    state: null,
    zip: null,
    year_built: null,
    notes: null,
    color: "#19394d",
    landlord_id: 1,
    created_at: "2026-01-01T00:00:00Z",
  };
}

function unit(id: number, name: string, property_id: number): Unit {
  return {
    id,
    property_id,
    name,
    bedrooms: 1,
    bathrooms: 1,
    sqft: null,
    market_rent: 0,
    status: "occupied",
    readiness_status: "ready",
    notes: null,
    created_at: "2026-01-01T00:00:00Z",
  };
}

function setInputValue(el: HTMLInputElement, value: string) {
  const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  proto?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("LandlordShareDocumentDialog", () => {
  let host: HTMLDivElement;
  let root: Root;
  let listUnits: ReturnType<typeof vi.fn>;
  let uploadPropertyDocument: ReturnType<typeof vi.fn>;
  let setError: ReturnType<typeof vi.fn>;
  let onShared: ReturnType<typeof vi.fn>;
  let onOpenChange: ReturnType<typeof vi.fn>;
  let resolveUnits: (rows: Unit[]) => void;

  beforeEach(() => {
    setError = vi.fn();
    onShared = vi.fn();
    onOpenChange = vi.fn();
    uploadPropertyDocument = vi.fn(async (input: Record<string, unknown>) => {
      return {
        id: 99,
        property_id: input.property_id as number,
        unit_id: (input.unit_id as number | null) ?? null,
        title: input.title as string,
        file_name: "lease.pdf",
        content_type: "application/pdf",
        byte_size: 10,
        storage_path: `${input.property_id}/x.pdf`,
        visibility: input.visibility as PropertyDocument["visibility"],
        category: (input.category as string) ?? "other",
        uploaded_by_role: "landlord",
        notes: null,
        created_at: "2026-11-30T12:00:00Z",
      } satisfies PropertyDocument;
    });
    listUnits = vi.fn(
      () =>
        new Promise<Unit[]>((resolve) => {
          resolveUnits = resolve;
        }),
    );
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  async function paint(opts?: {
    defaultUnitId?: number | null;
    defaultPropertyId?: number | null;
    properties?: Property[];
    lockProperty?: boolean;
  }) {
    const props = opts?.properties ?? [property(1, "Maple Court"), property(2, "Birch House")];
    await act(async () => {
      root.render(
        createElement(
          AppContext.Provider,
          {
            value: {
              properties: props,
              listUnits,
              uploadPropertyDocument,
              setError,
            } as never,
          },
          createElement(LandlordShareDocumentDialog, {
            open: true,
            onOpenChange,
            defaultPropertyId: opts?.defaultPropertyId ?? 1,
            defaultUnitId: opts && "defaultUnitId" in opts ? opts.defaultUnitId : 11,
            lockProperty: opts?.lockProperty ?? true,
            onShared,
          }),
        ),
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  async function openUnitSelect() {
    const triggers = [...document.querySelectorAll('[role="combobox"]')];
    // Property is locked (plain text); first combobox is Unit.
    const unitTrigger = triggers[0];
    if (!unitTrigger) throw new Error("unit select missing");
    await act(async () => {
      unitTrigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, cancelable: true }));
      unitTrigger.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
  }

  it("keeps a unit preset while units are still loading, then uploads with that unit_id", async () => {
    await paint({ defaultUnitId: 11 });
    expect(listUnits).toHaveBeenCalledWith(1);

    // Resolve after the empty-units coerce effect would have run in the buggy version.
    await act(async () => {
      resolveUnits([unit(11, "1A", 1), unit(12, "1B", 1)]);
      await Promise.resolve();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await openUnitSelect();
    const selected = [...document.querySelectorAll('[role="option"]')].find(
      (el) => el.getAttribute("data-state") === "checked" || el.getAttribute("aria-selected") === "true",
    );
    // Radix may mark selection via data-state on the item matching value 11.
    const optionTexts = [...document.querySelectorAll('[role="option"]')].map((el) => el.textContent?.trim());
    expect(optionTexts).toContain("1A");
    expect(optionTexts).toContain("Entire Property");
    // Preset must still be unit 11 — not coerced to Entire Property.
    expect(selected?.textContent?.trim() === "1A" || document.body.textContent?.includes("1A")).toBe(true);

    const fileInput = document.querySelector("#landlord-doc-file") as HTMLInputElement;
    const titleInput = document.querySelector("#landlord-doc-title") as HTMLInputElement;
    const file = new File(["%PDF"], "lease.pdf", { type: "application/pdf" });

    await act(async () => {
      setInputValue(titleInput, "Unit lease");
      Object.defineProperty(fileInput, "files", { value: [file], configurable: true });
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    });

    const share = [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === "Share");
    expect(share?.hasAttribute("disabled")).toBe(false);

    await act(async () => {
      share?.click();
    });

    expect(uploadPropertyDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        property_id: 1,
        unit_id: 11,
        title: "Unit lease",
        visibility: "landlord",
      }),
    );
  });

  it("surfaces listUnits failures instead of silently emptying the unit list", async () => {
    listUnits.mockImplementation(() => Promise.reject(new Error("units offline")));
    await paint({ defaultUnitId: 11 });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(setError).toHaveBeenCalledWith("units offline");
  });

  it("keeps a locked property preset when the portfolio list is empty", async () => {
    listUnits.mockResolvedValue([unit(11, "1A", 1)]);
    await paint({
      properties: [],
      defaultPropertyId: 1,
      defaultUnitId: null,
      lockProperty: true,
    });
    expect(document.body.textContent).toContain("Property #1");
    expect(document.body.textContent).not.toContain("No property available");
    expect(listUnits).toHaveBeenCalledWith(1);

    const fileInput = document.querySelector("#landlord-doc-file") as HTMLInputElement;
    const titleInput = document.querySelector("#landlord-doc-title") as HTMLInputElement;
    const file = new File(["%PDF"], "notice.pdf", { type: "application/pdf" });
    await act(async () => {
      setInputValue(titleInput, "Locked property share");
      Object.defineProperty(fileInput, "files", { value: [file], configurable: true });
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    });

    const share = [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === "Share");
    expect(share?.hasAttribute("disabled")).toBe(false);
    await act(async () => {
      share?.click();
    });
    expect(uploadPropertyDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        property_id: 1,
        unit_id: null,
        title: "Locked property share",
      }),
    );
  });

  async function fillAndShare(title: string) {
    const fileInput = document.querySelector("#landlord-doc-file") as HTMLInputElement;
    const titleInput = document.querySelector("#landlord-doc-title") as HTMLInputElement;
    const file = new File(["%PDF"], "doc.pdf", { type: "application/pdf" });
    await act(async () => {
      setInputValue(titleInput, title);
      Object.defineProperty(fileInput, "files", { value: [file], configurable: true });
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const share = [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === "Share");
    await act(async () => {
      share?.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it("shows an upload failure inside the dialog, stays open, and a retry succeeds", async () => {
    listUnits.mockResolvedValue([unit(11, "1A", 1)]);
    const realUpload = uploadPropertyDocument.getMockImplementation()!;
    uploadPropertyDocument.mockImplementationOnce(async () => {
      throw new Error("Storage upload failed");
    });
    await paint({ defaultUnitId: null });

    await fillAndShare("Retry me");
    const alert = document.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Storage upload failed");
    expect(setError).toHaveBeenCalledWith("Storage upload failed");
    expect(onShared).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);

    uploadPropertyDocument.mockImplementation(realUpload);
    const share = [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === "Share");
    expect(share?.hasAttribute("disabled")).toBe(false);
    await act(async () => {
      share?.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(uploadPropertyDocument).toHaveBeenCalledTimes(2);
    expect(onShared).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it("offers a retry when the unit list fails to load", async () => {
    listUnits.mockImplementationOnce(() => Promise.reject(new Error("units offline")));
    listUnits.mockResolvedValue([unit(11, "1A", 1)]);
    await paint({ defaultUnitId: null });
    const retry = [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === "Retry");
    expect(retry).toBeDefined();
    await act(async () => {
      retry?.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(listUnits).toHaveBeenCalledTimes(2);
    expect([...document.querySelectorAll("button")].some((el) => el.textContent?.trim() === "Retry")).toBe(false);
  });
});
