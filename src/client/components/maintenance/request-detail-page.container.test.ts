/**
 * @vitest-environment happy-dom
 */
/**
 * Behaviour lock for the RequestDetailPage container (WS-4a refactor guard).
 *
 * Mounts the real page against a fake app context and drives it the way a
 * person would: load states, every dialog kind, every mutation and its
 * banner. Each step records the markup of the page or the open dialog, and
 * the calls the page made, against snapshots captured BEFORE the page was
 * split into request/*. React's generated ids are renumbered in order of
 * appearance (only their numbering is an implementation detail).
 */
import { createHash } from "node:crypto";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppContext } from "@/context";
import { FEATURES } from "@/lib/feature-flags";
import type { StaffMember, UserAccountRow } from "@/lib/data";
import type { MaintenanceComment, MaintenancePhoto, MaintenanceStatusEvent, WorkOrder } from "@/types";

// Snapshots store a fingerprint (sha256 + length + a short head) of each rendered
// output instead of the full markup, so the snapshot file stays small. Any
// byte-level change still fails the test. To see the full diff, temporarily
// remove this serializer and run with -u on a scratch branch.
expect.addSnapshotSerializer({
  test: (v: unknown) => typeof v === "string" && v.length > 200,
  serialize: (v: string) =>
    `sha256:${createHash("sha256").update(v).digest("hex")} length:${v.length} head:${JSON.stringify(v.slice(0, 120))}`,
});

const dataCalls = vi.hoisted(() => ({
  log: [] as string[],
  accounts: [] as unknown[],
  fail: new Set<string>(),
  failMessage: "network",
}));

vi.mock("@/lib/data", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/data")>();
  const record =
    (name: string, result: () => unknown = () => undefined) =>
    async (...args: unknown[]) => {
      dataCalls.log.push(`data.${name}(${args.map(describeArg).join(", ")})`);
      if (dataCalls.fail.has(name)) throw new Error(dataCalls.failMessage);
      return result();
    };
  function describeArg(arg: unknown): string {
    if (typeof File !== "undefined" && arg instanceof File) return `File(${arg.name})`;
    return JSON.stringify(arg);
  }
  return {
    ...actual,
    listUserAccounts: record("listUserAccounts", () => dataCalls.accounts),
    retryMissingMaintenancePhoto: record("retryMissingMaintenancePhoto"),
    releaseMaintenanceRequest: record("releaseMaintenanceRequest"),
    confirmMaintenanceRequestFixed: record("confirmMaintenanceRequestFixed"),
    reopenMaintenanceRequestNotFixed: record("reopenMaintenanceRequestNotFixed"),
  };
});

// Imported after the mock so the page sees the fake data layer.
const { RequestDetailPage } = await import("@/components/maintenance/request-detail-page");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const previousTz = process.env.TZ;
process.env.TZ = "UTC";

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-25T15:00:00.000Z"));
});

afterAll(() => {
  vi.useRealTimers();
  if (previousTz === undefined) delete process.env.TZ;
  else process.env.TZ = previousTz;
});

// ── Fixtures ───────────────────────────────────────────────────────

function order(partial: Partial<WorkOrder> = {}): WorkOrder {
  return {
    id: 10,
    title: "Kitchen faucet leaking",
    property_id: 1,
    unit_id: 1,
    tenant_id: 1,
    vendor_id: null,
    description: "Kitchen faucet drips constantly.",
    category: "Plumbing",
    priority: "high",
    status: "in_progress",
    permission_to_enter: true,
    assigned_staff_id: 4,
    request_number: "MR-001000",
    scheduled_at: "2026-11-17",
    completed_at: null,
    worker_price: 42,
    landlord_price: 55,
    notes: null,
    created_at: "2026-11-14T14:12:00.000Z",
    property_name: "Maple Court",
    unit_name: "1A",
    tenant_first_name: "Tina",
    tenant_last_name: "Renter",
    ...partial,
  };
}

const staff: StaffMember[] = [
  { id: 1, first_name: "Ada", last_name: "Admin", email: "admin@example.test", job_title: "Operations manager", gets_request_alerts: true },
  { id: 4, first_name: "Sam", last_name: "Fixit", email: "sam@example.test", job_title: null, gets_request_alerts: false },
  { id: 5, first_name: "Pat", last_name: "Pending", email: "pat@example.test", job_title: null, gets_request_alerts: false },
];

const accounts: Partial<UserAccountRow>[] = [
  { user_id: "u-ada", email: "admin@example.test", role: "admin", staff_id: null, tenant_id: null, account_status: "approved" },
  { user_id: "u-sam", email: "sam@example.test", role: "maintenance", staff_id: 4, tenant_id: null, account_status: "approved" },
  { user_id: "u-pat", email: "pat@example.test", role: "maintenance", staff_id: 5, tenant_id: null, account_status: "pending" },
  { user_id: "u-tina", email: "tina@example.test", role: "tenant", staff_id: null, tenant_id: 1, account_status: "approved" },
];

const tenantPhoto: MaintenancePhoto = {
  id: 1,
  maintenance_request_id: 10,
  storage_path: "10/a.jpg",
  caption: null,
  created_at: "2026-11-14T14:20:00.000Z",
  uploaded_by_role: "tenant",
  uploaded_by_user_id: "u-tina",
  url: "https://example.test/faucet.jpg",
};

const missingWorkerPhoto: MaintenancePhoto = {
  id: 2,
  maintenance_request_id: 10,
  storage_path: "10/b.jpg",
  caption: null,
  created_at: "2026-11-24T09:50:00.000Z",
  uploaded_by_role: "maintenance",
  uploaded_by_user_id: "u-sam",
  url: null,
  missing: true,
};

const comments: MaintenanceComment[] = [
  {
    id: 1,
    maintenance_request_id: 10,
    body: "The drip is getting worse.",
    visibility: "tenant_visible",
    author_role: "tenant",
    author_staff_id: null,
    author_tenant_id: 1,
    created_at: "2026-11-15T23:20:00.000Z",
  },
  {
    id: 2,
    maintenance_request_id: 10,
    body: "Office only: waiting on the owner.",
    visibility: "internal",
    author_role: "admin",
    author_staff_id: null,
    author_tenant_id: null,
    created_at: "2026-11-15T23:30:00.000Z",
  },
];

const history: MaintenanceStatusEvent[] = [
  {
    id: 1,
    maintenance_request_id: 10,
    from_status: null,
    to_status: "Open",
    changed_by_role: "tenant",
    changed_by_user_id: "u-tina",
    note: "Created",
    created_at: "2026-11-14T14:12:00.000Z",
  },
  {
    id: 2,
    maintenance_request_id: 10,
    from_status: "Open",
    to_status: "Scheduled",
    changed_by_role: "admin",
    changed_by_user_id: "u-ada",
    note: null,
    created_at: "2026-11-16T13:30:00.000Z",
  },
  {
    id: 3,
    maintenance_request_id: 10,
    from_status: "Scheduled",
    to_status: "In Progress",
    changed_by_role: "maintenance",
    changed_by_user_id: "u-sam",
    note: null,
    created_at: "2026-11-24T09:40:00.000Z",
  },
];

// ── Fake app ───────────────────────────────────────────────────────

type Role = "admin" | "tenant" | "landlord" | "maintenance";

interface World {
  role: Role;
  order: WorkOrder | null;
  photos: MaintenancePhoto[];
  /** Method names that reject (with `failMessage`) until removed. */
  fail: Set<string>;
  failMessage: string;
  /** getWorkOrder waits for this when set (loading state). */
  hold: Promise<void> | null;
  log: string[];
}

let world: World;

function describeArg(arg: unknown): string {
  if (arg instanceof File) return `File(${arg.name})`;
  return JSON.stringify(arg);
}

function fakeApp() {
  const record =
    <T>(name: string, result: (...args: never[]) => T | Promise<T>) =>
    async (...args: unknown[]): Promise<T> => {
      world.log.push(`app.${name}(${args.map(describeArg).join(", ")})`);
      if (world.fail.has(name)) throw new Error(world.failMessage);
      return result(...(args as never[]));
    };
  let uploads = 100;
  return {
    isAdmin: world.role === "admin",
    isTenant: world.role === "tenant",
    isLandlord: world.role === "landlord",
    canEditWorkOrders: world.role === "admin" || world.role === "maintenance",
    canAcceptAndSchedule: world.role === "admin",
    vendors: [
      { id: 3, name: "Acme Plumbing" },
      { id: 7, name: "Bright Sparks" },
    ],
    setNotice: (message: string) => world.log.push(`app.setNotice(${JSON.stringify(message)})`),
    getWorkOrder: record("getWorkOrder", async () => {
      if (world.hold) await world.hold;
      return world.order;
    }),
    getAvailableJobLocation: record("getAvailableJobLocation", () => ({
      property_name: null,
      street_address: "12 High St",
      unit_label: "2B",
    })),
    listMaintenancePhotos: record("listMaintenancePhotos", () => world.photos),
    listMaintenanceComments: record("listMaintenanceComments", () => comments),
    listMaintenanceStatusHistory: record("listMaintenanceStatusHistory", () => history),
    listStaff: record("listStaff", () => staff),
    updateWorkOrder: record("updateWorkOrder", () => undefined),
    deleteWorkOrder: record("deleteWorkOrder", () => undefined),
    uploadMaintenancePhoto: record("uploadMaintenancePhoto", (_id: number, file: File) => ({
      ...tenantPhoto,
      id: ++uploads,
      storage_path: `10/${file.name}`,
      uploaded_by_role: world.role,
      uploaded_by_user_id: "u-viewer",
    })),
    addMaintenanceComment: record("addMaintenanceComment", () => undefined),
    acceptMaintenanceRequest: record("acceptMaintenanceRequest", () => undefined),
  };
}

// ── Driving the page ───────────────────────────────────────────────

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  world = {
    role: "admin",
    order: order(),
    photos: [tenantPhoto],
    fail: new Set(),
    failMessage: "network",
    hold: null,
    log: [],
  };
  dataCalls.log = world.log;
  dataCalls.accounts = [];
  dataCalls.fail = world.fail;
  dataCalls.failMessage = "network";
  // Previews get stable URLs (the real ones are random); freeing one is a call.
  let previews = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation((file) => `blob:preview-${++previews}-${(file as File).name}`);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
    world.log.push(`URL.revokeObjectURL(${JSON.stringify(url)})`);
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  host.remove();
  document.body.innerHTML = "";
  FEATURES.workerSelfClaim = false;
  window.history.replaceState(null, "", "/");
});

async function settle() {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

interface MountOptions {
  role?: Role;
  order?: WorkOrder | null;
  viewerStaffId?: number | null;
  viewerTenantId?: number | null;
  viewerUserId?: string | null;
  viewerDisplayName?: string | null;
}

async function mount(opts: MountOptions = {}) {
  if (opts.role) world.role = opts.role;
  if (opts.order !== undefined) world.order = opts.order;
  if (world.role === "admin") dataCalls.accounts = accounts;
  const app = fakeApp();
  await act(async () => {
    root.render(
      createElement(
        AppContext.Provider,
        { value: app as never },
        createElement(RequestDetailPage, {
          id: 10,
          navigate: (to: string) => world.log.push(`navigate(${JSON.stringify(to)})`),
          viewerStaffId: opts.viewerStaffId,
          viewerTenantId: opts.viewerTenantId,
          viewerUserId: opts.viewerUserId,
          viewerDisplayName: opts.viewerDisplayName,
        }),
      ),
    );
  });
  await settle();
}

/** Renumber React's generated ids («r1», _r_1_, :r1:) in order of appearance. */
function normalizeIds(html: string): string {
  const seen = new Map<string, string>();
  return html.replace(/«[^»]+»|_r_[0-9a-z]+_|:r[0-9a-z]+:/g, (token) => {
    let next = seen.get(token);
    if (!next) {
      next = `«id${seen.size}»`;
      seen.set(token, next);
    }
    return next;
  });
}

function takeLog(): string[] {
  return world.log.splice(0, world.log.length);
}

function page(): string {
  return normalizeIds(host.innerHTML);
}

function dialog(): string {
  const open = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')];
  return normalizeIds(open.map((el) => el.outerHTML).join("\n"));
}

function bannerText(): string {
  return [...document.querySelectorAll('[role="status"], [role="alert"]')]
    .map((el) => el.textContent?.trim() ?? "")
    .filter(Boolean)
    .join(" | ");
}

/** One snapshot per step: what the page asked for, what it shows. */
function step(label: string, markup: "page" | "dialog" | "none" = "none") {
  const record = {
    calls: takeLog(),
    banner: bannerText(),
    ...(markup === "page" ? { page: page() } : markup === "dialog" ? { dialog: dialog() } : {}),
  };
  expect(JSON.stringify(record, null, 1)).toMatchSnapshot(label);
}

function findButton(name: string, scope: ParentNode = document): HTMLButtonElement {
  const match = [...scope.querySelectorAll("button")].find(
    (el) => el.textContent?.trim() === name || el.getAttribute("aria-label") === name,
  );
  if (!match) throw new Error(`button "${name}" missing`);
  return match;
}

function openDialogNode(): HTMLElement {
  const node = document.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]');
  if (!node) throw new Error("no open dialog");
  return node;
}

async function click(name: string, scope?: ParentNode) {
  const button = findButton(name, scope);
  await act(async () => {
    button.click();
  });
  await settle();
}

async function clickInDialog(name: string) {
  await click(name, openDialogNode());
}

async function type(selector: string, value: string) {
  const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
  if (!el) throw new Error(`field ${selector} missing`);
  const proto = Object.getPrototypeOf(el) as object;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  await act(async () => {
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function chooseNative(selector: string, value: string) {
  const el = document.querySelector<HTMLSelectElement>(selector);
  if (!el) throw new Error(`select ${selector} missing`);
  await act(async () => {
    el.value = value;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function pickFiles(input: HTMLInputElement, names: string[]) {
  const files = names.map((name) => new File(["x"], name, { type: "image/jpeg" }));
  Object.defineProperty(input, "files", { value: files, configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
}

async function submitDialog(primary: string) {
  await clickInDialog(primary);
}

// ── Scenarios ──────────────────────────────────────────────────────

describe("RequestDetailPage container lock: load states", () => {
  it("loading, then the loaded admin page with names from the accounts list", async () => {
    let release = () => undefined as void;
    world.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    await mount({ role: "admin", viewerUserId: "u-ada" });
    step("loading", "page");
    world.hold = null;
    await act(async () => release());
    await settle();
    step("loaded", "page");
  });

  it("load error offers Retry, which loads the page", async () => {
    world.fail.add("getWorkOrder");
    await mount({ role: "tenant", viewerTenantId: 1, viewerUserId: "u-tina" });
    step("error", "page");
    world.fail.delete("getWorkOrder");
    await click("Retry");
    step("after retry", "page");
  });

  it("a request the viewer may not read is not available", async () => {
    await mount({ role: "landlord", order: null, viewerUserId: "u-lord" });
    step("not available", "page");
    await click("Go to Home");
    step("go home");
  });

  it("photos fail on their own; Retry reloads just the photos", async () => {
    world.fail.add("listMaintenancePhotos");
    await mount({ role: "admin", viewerUserId: "u-ada" });
    step("photos failed", "page");
    world.fail.delete("listMaintenancePhotos");
    await click("Retry");
    step("photos retried", "page");
  });

  it("a silent reload that fails shows a banner, not the error page", async () => {
    await mount({ role: "maintenance", viewerStaffId: 4, viewerUserId: "u-sam", order: order({ status: "scheduled" }) });
    takeLog();
    world.fail.add("getWorkOrder");
    await click("Start work");
    step("refresh failed", "page");
  });

  it("?from= sets the back label and target", async () => {
    window.history.replaceState(null, "", "/maintenance/10?from=%2Fcalendar%3Fweek%3D2026-11-23");
    await mount({ role: "admin", viewerUserId: "u-ada" });
    takeLog();
    expect(page()).toContain("Calendar");
    await click("Back to Calendar");
    step("back");
  });

  it("each role's loaded page", async () => {
    await mount({ role: "landlord", viewerUserId: "u-lord", viewerDisplayName: "Lou Lord" });
    step("landlord", "page");
    await click("Message the Landlord Gopher Team");
    step("landlord messages the office");
  });

  it("worker's loaded page", async () => {
    await mount({ role: "maintenance", viewerStaffId: 4, viewerUserId: "u-sam" });
    step("worker", "page");
  });

  it("pooled job: the worker sees the address from the job-location RPC", async () => {
    FEATURES.workerSelfClaim = true;
    await mount({
      role: "maintenance",
      viewerStaffId: 4,
      viewerUserId: "u-sam",
      order: order({ status: "open", assigned_staff_id: null, property_name: null, unit_name: null }),
    });
    step("pooled", "page");
  });
});

describe("RequestDetailPage container lock: admin dialogs", () => {
  it("assign and schedule a New request", async () => {
    await mount({
      role: "admin",
      viewerUserId: "u-ada",
      order: order({ status: "open", assigned_staff_id: null, scheduled_at: null }),
    });
    takeLog();
    await click("Assign Technician and Schedule Visit");
    step("assign open", "dialog");
    await chooseNative('[role="dialog"] select', "4");
    await type("#assign-date", "2026-11-27");
    step("assign filled", "dialog");
    await submitDialog("Assign Technician and Schedule Visit");
    step("assigned", "page");
  });

  it("open with an assignee but no visit yet", async () => {
    await mount({ role: "admin", viewerUserId: "u-ada", order: order({ status: "open", scheduled_at: null }) });
    takeLog();
    step("open with assignee", "page");
  });

  it("edit details: validation, then save", async () => {
    await mount({ role: "admin", viewerUserId: "u-ada" });
    takeLog();
    await click("Edit details");
    step("edit open", "dialog");
    await type("#edit-title", "  ");
    step("edit empty title", "dialog");
    await type("#edit-title", "Kitchen tap leaking");
    await type("#edit-description", "Drips all night.");
    await act(async () => {
      document.querySelector<HTMLInputElement>('[role="dialog"] input[type="checkbox"]')?.click();
    });
    await submitDialog("Save");
    step("edit saved", "page");
  });

  it("edit details: save fails", async () => {
    await mount({ role: "admin", viewerUserId: "u-ada" });
    takeLog();
    await click("Edit details");
    world.fail.add("updateWorkOrder");
    await submitDialog("Save");
    step("edit failed", "dialog");
  });

  it("vendor: choose and save", async () => {
    await mount({ role: "admin", viewerUserId: "u-ada" });
    takeLog();
    await click("Select Vendor");
    step("vendor open", "dialog");
    await chooseNative('[role="dialog"] select', "7");
    await submitDialog("Save");
    step("vendor saved");
  });

  it("cost: bad input, no change, then a change", async () => {
    await mount({ role: "admin", viewerUserId: "u-ada" });
    takeLog();
    await click("Edit Maintenance Amounts");
    step("cost open", "dialog");
    await type("#cost-worker", "abc");
    await submitDialog("Save");
    step("cost invalid", "dialog");
    await type("#cost-worker", "42");
    await submitDialog("Save");
    step("cost unchanged closes");
    await click("Edit Maintenance Amounts");
    await type("#cost-landlord", "60.5");
    await submitDialog("Save");
    step("cost saved");
  });

  it("cost: save fails", async () => {
    await mount({ role: "admin", viewerUserId: "u-ada" });
    takeLog();
    await click("Edit Maintenance Amounts");
    await type("#cost-worker", "50");
    world.fail.add("updateWorkOrder");
    await submitDialog("Save");
    step("cost failed", "dialog");
  });

  it("delete: confirm, then leave the page", async () => {
    await mount({ role: "admin", viewerUserId: "u-ada" });
    takeLog();
    await click("Delete");
    step("delete open", "dialog");
    await clickInDialog("Delete Maintenance Request");
    step("deleted");
  });

  it("delete fails", async () => {
    await mount({ role: "admin", viewerUserId: "u-ada" });
    takeLog();
    await click("Delete");
    world.fail.add("deleteWorkOrder");
    await clickInDialog("Delete Maintenance Request");
    step("delete failed");
  });

  it("reopen a completed request", async () => {
    await mount({
      role: "admin",
      viewerUserId: "u-ada",
      order: order({ status: "closed", completed_at: "2026-11-24T10:00:00.000Z", resolution_notes: "Fixed." }),
    });
    takeLog();
    await click("Reopen Request");
    step("reopened");
  });

  it("messages: public and internal", async () => {
    await mount({ role: "admin", viewerUserId: "u-ada" });
    takeLog();
    await type('input[aria-label="Shared Message"]', "On our way.");
    await click("Send");
    step("sent public", "page");
    world.fail.add("addMaintenanceComment");
    await type('input[aria-label="Shared Message"]', "Will fail.");
    await click("Send");
    step("send failed");
  });
});

describe("RequestDetailPage container lock: worker", () => {
  it("start work, then put on hold", async () => {
    await mount({ role: "maintenance", viewerStaffId: 4, viewerUserId: "u-sam", order: order({ status: "scheduled" }) });
    takeLog();
    await click("Start work");
    step("started");
    await click("Put on hold");
    step("hold open", "dialog");
    await type("#hold-reason", "Waiting for part");
    await type("#hold-follow-up", "2026-11-30");
    await submitDialog("Put on hold");
    step("held");
  });

  it.each([
    ["scheduled", ["Start work", "Put on hold"]],
    ["in_progress", ["Mark Completed", "Put on hold"]],
  ] as const)("no staff id yet (%s): status buttons are disabled and change nothing", async (status, labels) => {
    await mount({ role: "maintenance", viewerStaffId: null, viewerUserId: "u-sam", order: order({ status }) });
    takeLog();
    for (const label of labels) {
      const buttons = [...document.querySelectorAll("button")].filter((el) => el.textContent?.trim() === label);
      expect(buttons.length, label).toBeGreaterThan(0);
      expect(buttons.every((el) => el.disabled), label).toBe(true);
      await act(async () => {
        for (const el of buttons) el.click();
      });
      await settle();
    }
    expect(takeLog().filter((call) => call.startsWith("app.updateWorkOrder"))).toEqual([]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it.each([
    ["scheduled", ["Start work", "Put on hold"]],
    ["in_progress", ["Mark Completed", "Put on hold"]],
  ] as const)("matching staff id (%s): status buttons are enabled", async (status, labels) => {
    await mount({ role: "maintenance", viewerStaffId: 4, viewerUserId: "u-sam", order: order({ status }) });
    for (const label of labels) expect(findButton(label).disabled, label).toBe(false);
  });

  it("complete: needs a photo, upload one, then complete", async () => {
    await mount({ role: "maintenance", viewerStaffId: 4, viewerUserId: "u-sam" });
    takeLog();
    await click("Mark Completed");
    step("complete open", "dialog");
    await type('[role="dialog"] textarea', "Replaced the cartridge.");
    const input = openDialogNode().querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("no photo input in the Complete dialog");
    await pickFiles(input, ["done.jpg"]);
    step("complete with photo", "dialog");
  });

  it("complete: server refuses for a photo, then a generic failure", async () => {
    world.photos = [tenantPhoto, { ...missingWorkerPhoto, missing: false, url: "https://example.test/b.jpg" }];
    await mount({ role: "maintenance", viewerStaffId: 4, viewerUserId: "u-sam" });
    takeLog();
    await click("Mark Completed");
    await type('[role="dialog"] textarea', "Replaced the cartridge.");
    world.fail.add("updateWorkOrder");
    world.failMessage = "completion photo required";
    await submitDialog("Mark Completed");
    step("complete photo refused", "dialog");
    world.failMessage = "network";
    await submitDialog("Mark Completed");
    step("complete failed", "dialog");
    world.fail.delete("updateWorkOrder");
    await submitDialog("Mark Completed");
    step("completed", "page");
  });

  it("photos on the page: a failed upload, Retry, Remove", async () => {
    await mount({ role: "maintenance", viewerStaffId: 4, viewerUserId: "u-sam" });
    takeLog();
    const input = host.querySelector<HTMLInputElement>('input[type="file"][multiple]') ?? host.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("no photo input");
    world.fail.add("uploadMaintenancePhoto");
    await pickFiles(input, ["one.jpg", "two.jpg"]);
    step("two failed", "page");
    world.fail.delete("uploadMaintenancePhoto");
    await click("Retry one.jpg");
    step("one retried", "page");
    await click("Remove two.jpg");
    step("removed", "page");
  });

  it("photo on the page uploads", async () => {
    await mount({ role: "maintenance", viewerStaffId: 4, viewerUserId: "u-sam" });
    takeLog();
    const input = host.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("no photo input");
    await pickFiles(input, ["ok.jpg"]);
    step("uploaded", "page");
  });

  it("a saved photo whose file never arrived can be uploaded again", async () => {
    world.photos = [tenantPhoto, missingWorkerPhoto];
    await mount({ role: "maintenance", viewerStaffId: 4, viewerUserId: "u-sam" });
    step("missing photo", "page");
    const input = host.querySelector<HTMLInputElement>('input[type="file"]:not([data-testid])');
    if (!input) throw new Error("no retry input for the missing photo");
    await click("Retry Photo");
    await pickFiles(input, ["again.jpg"]);
    step("missing retried");
    world.fail.add("retryMissingMaintenancePhoto");
    await click("Retry Photo");
    await pickFiles(input, ["again2.jpg"]);
    step("missing retry failed", "page");
  });

  it("self-claim: accept a pooled job", async () => {
    FEATURES.workerSelfClaim = true;
    await mount({
      role: "maintenance",
      viewerStaffId: 4,
      viewerUserId: "u-sam",
      order: order({ status: "open", assigned_staff_id: null }),
    });
    takeLog();
    await click("Accept Job");
    step("accepted");
    world.fail.add("acceptMaintenanceRequest");
    world.failMessage = "already taken";
    await click("Accept Job");
    step("taken");
  });

  it("self-claim: release a held job", async () => {
    FEATURES.workerSelfClaim = true;
    await mount({ role: "maintenance", viewerStaffId: 4, viewerUserId: "u-sam", order: order({ status: "scheduled" }) });
    takeLog();
    await click("Release Job");
    step("release open", "dialog");
    await type('[role="dialog"] textarea', "Need a part");
    world.fail.add("releaseMaintenanceRequest");
    await submitDialog("Release Job");
    step("release failed", "dialog");
    world.fail.delete("releaseMaintenanceRequest");
    await submitDialog("Release Job");
    step("released");
  });
});

describe("RequestDetailPage container lock: tenant", () => {
  const done = () =>
    order({ status: "closed", completed_at: "2026-11-24T10:00:00.000Z", resolution_notes: "Replaced the cartridge." });

  it("confirms it's fixed", async () => {
    await mount({ role: "tenant", viewerTenantId: 1, viewerUserId: "u-tina", order: done() });
    step("ask", "page");
    await click("Yes, It’s Fixed");
    step("confirmed");
  });

  it("confirm fails", async () => {
    await mount({ role: "tenant", viewerTenantId: 1, viewerUserId: "u-tina", order: done() });
    takeLog();
    world.fail.add("confirmMaintenanceRequestFixed");
    await click("Yes, It’s Fixed");
    step("confirm failed");
  });

  it("still a problem: already confirmed, generic failure, then reopened", async () => {
    await mount({ role: "tenant", viewerTenantId: 1, viewerUserId: "u-tina", order: done() });
    takeLog();
    await click("Still a Problem");
    step("not fixed open", "dialog");
    await type('[role="dialog"] textarea', "Still dripping.");
    world.fail.add("reopenMaintenanceRequestNotFixed");
    dataCalls.failMessage = "already confirmed";
    await submitDialog("Reopen request");
    step("not fixed already confirmed", "dialog");
    dataCalls.failMessage = "network";
    await submitDialog("Reopen request");
    step("not fixed failed", "dialog");
    world.fail.delete("reopenMaintenanceRequestNotFixed");
    await submitDialog("Reopen request");
    step("reopened");
  });

  it("sends a message", async () => {
    await mount({ role: "tenant", viewerTenantId: 1, viewerUserId: "u-tina" });
    takeLog();
    await type('input[aria-label="Message"]', "Thanks!");
    await click("Send");
    step("sent");
  });
});
