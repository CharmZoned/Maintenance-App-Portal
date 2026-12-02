/**
 * @vitest-environment happy-dom
 *
 * W3: request-linked office threads on the request page (contract §2.5) and the shared
 * thread's label / money warning. Visibility per role: admin both threads, the worker on the
 * offer or job their own, the owning landlord their own, the tenant none.
 */
import { createElement } from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminWorkflowView } from "@/lib/maintenance-workflow";
import { RequestComposer } from "../request-timeline";
import { RequestOfficeThreads } from "./office-threads";
import { speakerFor, threadsFor, workerStaffIdFor } from "./office-threads-data";
import { looksLikeMoney, SHARED_THREAD_LABEL } from "./shared-thread-hint";
import { cleanup, landlordView, render, settle, tenantView, text, workOrder, workerView } from "./v2-test-utils";

const mocks = vi.hoisted(() => ({
  me: "u-me" as string | null,
  messages: vi.fn(),
  accounts: vi.fn(),
  send: vi.fn(),
  owner: vi.fn(),
}));

vi.mock("./office-threads-data", async (importActual) => ({
  ...(await importActual<typeof import("./office-threads-data")>()),
  currentUserId: async () => mocks.me,
  listRequestOfficeMessages: mocks.messages,
  landlordIdForProperty: mocks.owner,
}));

vi.mock("@/lib/data", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/data")>()),
  listUserAccounts: mocks.accounts,
  sendOfficeMessage: mocks.send,
}));

const adminView = (offers: Array<{ staff_id: number; status: string }> = []) =>
  ({
    ...tenantView(),
    viewer_role: "admin",
    current_version_id: null,
    approved_version_id: null,
    info_requested_from: null,
    emergency: null,
    versions: [],
    offers,
    approvals: [],
    change_orders: [],
    events: [],
    markup_rule: null,
  }) as unknown as AdminWorkflowView;

const accounts = [
  { user_id: "u-sam", role: "maintenance", staff_id: 3, landlord_id: null, tenant_id: null, account_status: "approved", email: "s", created_at: "" },
  { user_id: "u-lena", role: "landlord", staff_id: null, landlord_id: 21, tenant_id: null, account_status: "approved", email: "l", created_at: "" },
];

beforeEach(() => {
  mocks.me = "u-me";
  mocks.messages.mockReset().mockResolvedValue([]);
  mocks.accounts.mockReset().mockResolvedValue(accounts);
  mocks.owner.mockReset().mockResolvedValue(21);
  mocks.send.mockReset().mockResolvedValue({});
});

afterEach(() => cleanup());

const headings = () => [...document.querySelectorAll("h3")].map((h) => h.textContent);
const chips = () => [...document.querySelectorAll("[data-testid=audience-chip]")].map((c) => c.textContent);

describe("[R6] request office threads: who sees which thread", () => {
  it("admin: Office ↔ worker (the assigned worker) and Office ↔ landlord (the owner), each with a chip", async () => {
    await render(createElement(RequestOfficeThreads, { requestId: 10, order: workOrder({ assigned_staff_id: 3 }), view: adminView() }));
    expect(headings()).toEqual(["Office ↔ worker", "Office ↔ landlord"]);
    expect(chips()).toEqual(["Private · office and technician", "Private · office and owner"]);
    expect(mocks.messages).toHaveBeenCalledWith(10, "u-sam");
    expect(mocks.messages).toHaveBeenCalledWith(10, "u-lena");
    expect(text()).toContain("Regarding #MR-001000");
  });

  it("admin before assignment: the worker holding the live offer", async () => {
    await render(createElement(RequestOfficeThreads, {
      requestId: 10, order: workOrder({ assigned_staff_id: null }), view: adminView([{ staff_id: 3, status: "open" }]),
    }));
    expect(headings()).toEqual(["Office ↔ worker", "Office ↔ landlord"]);
  });

  it("worker on the offer: only their own thread", async () => {
    await render(createElement(RequestOfficeThreads, { requestId: 10, order: workOrder(), view: workerView() }));
    expect(headings()).toEqual(["Office ↔ worker"]);
    expect(mocks.messages).toHaveBeenCalledWith(10, "u-me");
    expect(mocks.accounts).not.toHaveBeenCalled();
  });

  it("owning landlord: only their own thread", async () => {
    await render(createElement(RequestOfficeThreads, { requestId: 10, order: workOrder(), view: landlordView() }));
    expect(headings()).toEqual(["Office ↔ landlord"]);
    expect(chips()).toEqual(["Private · office and owner"]);
  });

  it("tenant: nothing at all, and no reads", async () => {
    await render(createElement(RequestOfficeThreads, { requestId: 10, order: workOrder(), view: tenantView() }));
    expect(document.querySelector("[data-testid=request-office-threads]")).toBeNull();
    expect(mocks.messages).not.toHaveBeenCalled();
  });

  it("messages show who wrote them; sending links the message to the request", async () => {
    mocks.messages.mockResolvedValue([
      { id: 1, created_at: "2026-11-30T09:00:00Z", thread_user_id: "u-me", author_user_id: "u-admin", author_role: "admin", body: "Can you do 180?", request_id: 10 },
      { id: 2, created_at: "2026-11-30T09:05:00Z", thread_user_id: "u-me", author_user_id: "u-me", author_role: "maintenance", body: "Yes", request_id: 10 },
    ]);
    await render(createElement(RequestOfficeThreads, { requestId: 10, order: workOrder(), view: workerView() }));
    expect(text()).toContain("Landlord Gopher");
    expect(text()).toContain("Can you do 180?");
    const field = document.querySelector("textarea")!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(field, "See you at 9");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      [...document.querySelectorAll("button")].find((b) => b.textContent === "Send")!.click();
    });
    await settle();
    expect(mocks.send).toHaveBeenCalledWith("u-me", "See you at 9", { requestId: 10 });
  });
});

describe("[R6] office thread helpers", () => {
  it("threadsFor / workerStaffIdFor / speakerFor", () => {
    expect(threadsFor({ viewerRole: "tenant", myUserId: "u" })).toEqual([]);
    expect(threadsFor({ viewerRole: "admin", myUserId: "a", workerUserId: null, landlordUserId: "l" }).map((t) => t.kind)).toEqual(["landlord"]);
    expect(workerStaffIdFor(null, [{ staff_id: 4, status: "withdrawn" }, { staff_id: 5, status: "accepted" }])).toBe(5);
    expect(workerStaffIdFor(null, [{ staff_id: 4, status: "expired" }])).toBeNull();
    expect(speakerFor({ author_role: "admin", author_user_id: "x" }, { role: "admin", userId: "y" })).toEqual({ name: "Office", ours: true });
    expect(speakerFor({ author_role: "landlord", author_user_id: "x" }, { role: "admin", userId: "y" })).toEqual({ name: "Owner", ours: false });
  });
});

describe("[R6] shared thread: label and soft money warning", () => {
  const composer = (notice?: "label" | "label_and_warning") =>
    createElement(RequestComposer, { composer: { showInternalToggle: false, onSend: vi.fn(), ...(notice ? { sharedThreadNotice: notice } : {}) } });

  async function type(value: string) {
    const input = document.querySelector("input")!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  it("labels the shared thread and warns (without blocking) when $ or digits are typed", async () => {
    await render(composer("label_and_warning"));
    expect(text()).toContain(SHARED_THREAD_LABEL);
    expect(SHARED_THREAD_LABEL).toBe("Visible to tenant, owner and technician");
    expect(document.querySelector("[data-testid=shared-thread-money-warning]")).toBeNull();
    await type("It will be $200");
    expect(document.querySelector("[data-testid=shared-thread-money-warning]")).not.toBeNull();
    const send = [...document.querySelectorAll("button")].find((b) => b.textContent === "Send")!;
    expect(send.disabled).toBe(false);
    await type("See you tomorrow");
    expect(document.querySelector("[data-testid=shared-thread-money-warning]")).toBeNull();
  });

  it("the tenant's composer gets the label only; a v1 composer gets neither", async () => {
    await render(composer("label"));
    await type("Unit 2B, $5");
    expect(text()).toContain(SHARED_THREAD_LABEL);
    expect(document.querySelector("[data-testid=shared-thread-money-warning]")).toBeNull();
    cleanup();
    await render(composer());
    await type("$200");
    expect(text()).not.toContain(SHARED_THREAD_LABEL);
    expect(document.querySelector("[data-testid=shared-thread-money-warning]")).toBeNull();
  });

  it("looksLikeMoney", () => {
    expect(looksLikeMoney("$")).toBe(true);
    expect(looksLikeMoney("about 3 hours")).toBe(true);
    expect(looksLikeMoney("tomorrow morning")).toBe(false);
  });
});
