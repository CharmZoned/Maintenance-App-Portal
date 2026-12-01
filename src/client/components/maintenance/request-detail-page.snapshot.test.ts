/**
 * Markup lock for RequestDetailView (WS-4a refactor guard).
 *
 * Renders the request page view for every viewer role across representative
 * request states and compares the static markup byte for byte with the
 * committed snapshots. The snapshots were captured BEFORE request-detail-page
 * was split into request/*, so a diff here means the refactor (or a later
 * change) altered rendered output. Update them (`vitest -u`) only for an
 * intended UI change.
 *
 * Time and zone are pinned: day words ("Today", "Sat 14 Nov") depend on both.
 */
import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { RequestDetailView, type RequestDetailViewProps } from "@/components/maintenance/request-detail-page";
import type { StaffMember } from "@/lib/data";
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
  { id: 9, first_name: "Olly", last_name: "Other", email: "olly@example.test", job_title: "Electrician", gets_request_alerts: false },
];

const photos: MaintenancePhoto[] = [
  {
    id: 1,
    maintenance_request_id: 10,
    storage_path: "10/a.jpg",
    caption: null,
    created_at: "2026-11-14T14:20:00.000Z",
    uploaded_by_role: "tenant",
    uploaded_by_user_id: "u-tina",
    url: "https://example.test/faucet.jpg",
  },
  {
    id: 2,
    maintenance_request_id: 10,
    storage_path: "10/b.jpg",
    caption: null,
    created_at: "2026-11-24T09:50:00.000Z",
    uploaded_by_role: "maintenance",
    uploaded_by_user_id: "u-sam",
    url: "https://example.test/fixed.jpg",
  },
  {
    id: 3,
    maintenance_request_id: 10,
    storage_path: "10/c.jpg",
    caption: null,
    created_at: "2026-11-24T09:55:00.000Z",
    uploaded_by_role: "maintenance",
    uploaded_by_user_id: "u-sam",
    url: null,
    missing: true,
  },
];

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
    author_staff_id: 1,
    author_tenant_id: null,
    created_at: "2026-11-15T23:30:00.000Z",
  },
  {
    id: 3,
    maintenance_request_id: 10,
    body: "Coming Tuesday morning.",
    visibility: "tenant_visible",
    author_role: "maintenance",
    author_staff_id: 4,
    author_tenant_id: null,
    created_at: "2026-11-16T14:00:00.000Z",
  },
];

const history: MaintenanceStatusEvent[] = [
  {
    id: 1,
    maintenance_request_id: 10,
    from_status: null,
    to_status: "Open",
    changed_by_role: "tenant",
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

const noop = () => undefined;

/** Every callback the container can pass, so every control renders. */
const allHandlers: Partial<RequestDetailViewProps> = {
  onAssign: noop,
  onChangeStatus: noop,
  onEditVendor: noop,
  onEditCost: noop,
  onEdit: noop,
  onDelete: noop,
  onAddPhotos: noop,
  onRetryPendingPhoto: noop,
  onDiscardPendingPhoto: noop,
  canRetryMissingPhoto: () => true,
  onRetryMissingPhoto: noop,
  onSend: noop,
  onReopen: noop,
  onReleaseJob: noop,
  onConfirmFixed: noop,
  onStillProblem: noop,
  onMessageOffice: noop,
  onRetryPhotos: noop,
};

const nameForUserId = (uid: string) => ({ "u-ada": "Ada Admin", "u-sam": "Sam Fixit" })[uid] ?? null;

function render(props: Partial<RequestDetailViewProps> = {}): string {
  return renderToStaticMarkup(
    createElement(RequestDetailView, {
      role: "admin",
      order: order(),
      photos,
      comments,
      history,
      staff,
      onBack: noop,
      ...props,
    }),
  );
}

type Viewer = { name: string; props: Partial<RequestDetailViewProps> };

const viewers: Viewer[] = [
  { name: "admin", props: { role: "admin", viewerStaffId: 1, viewerUserId: "u-ada", soleAdminStaffId: 1 } },
  { name: "tenant", props: { role: "tenant", viewerTenantId: 1, viewerUserId: "u-tina" } },
  { name: "landlord", props: { role: "landlord", viewerUserId: "u-lord" } },
  { name: "assigned worker", props: { role: "maintenance", viewerStaffId: 4, viewerUserId: "u-sam" } },
  { name: "outsider worker", props: { role: "maintenance", viewerStaffId: 9, viewerUserId: "u-olly" } },
  { name: "read-only viewer", props: { role: "viewer" } },
];

type State = { name: string; order: Partial<WorkOrder>; props?: Partial<RequestDetailViewProps> };

const states: State[] = [
  {
    name: "new (open, unassigned, no prices, no photos)",
    order: { status: "open", assigned_staff_id: null, scheduled_at: null, worker_price: null, landlord_price: null },
    props: { photos: [], comments: comments.slice(0, 1), history: history.slice(0, 1) },
  },
  {
    name: "open with assignee (no request number)",
    order: { status: "open", request_number: null, scheduled_at: null },
    props: { history: history.slice(0, 1) },
  },
  {
    name: "scheduled with a window and a vendor",
    order: {
      status: "scheduled",
      scheduled_at: "2026-11-26T08:00:00.000Z",
      scheduled_end_at: "2026-11-26T12:00:00.000Z",
      vendor_id: 3,
      vendor_name: "Acme Plumbing",
      priority: "urgent",
    },
    props: { history: history.slice(0, 2) },
  },
  { name: "in progress", order: {} },
  {
    name: "on hold",
    order: { status: "on_hold", hold_reason: "Waiting for part", next_follow_up_date: "2026-11-30", priority: "low" },
  },
  {
    name: "closed, waiting for the tenant",
    order: {
      status: "closed",
      completed_at: "2026-11-24T10:00:00.000Z",
      resolution_notes: "Replaced the faucet cartridge.",
    },
  },
  {
    name: "closed, tenant confirmed, landlord price only",
    order: {
      status: "closed",
      completed_at: "2026-11-24T10:00:00.000Z",
      resolution_notes: "Replaced the faucet cartridge.",
      tenant_fix_response: "confirmed",
      tenant_fix_responded_at: "2026-11-24T11:00:00.000Z",
      worker_price: null,
      landlord_price: 240.5,
    },
  },
  {
    name: "closed, tenant says not fixed, no description",
    order: {
      status: "closed",
      completed_at: "2026-11-24T10:00:00.000Z",
      resolution_notes: null,
      description: null,
      category: "",
      permission_to_enter: false,
      tenant_fix_response: "not_fixed",
      tenant_fix_responded_at: "2026-11-25T09:00:00.000Z",
      tenant_fix_note: "Still dripping under the sink.",
    },
  },
];

describe("RequestDetailView markup lock", () => {
  for (const viewer of viewers) {
    describe(viewer.name, () => {
      for (const state of states) {
        it(state.name, () => {
          const html = render({
            ...allHandlers,
            nameForUserId,
            ...viewer.props,
            ...state.props,
            order: order(state.order),
          });
          expect(html).toMatchSnapshot();
        });
      }
    });
  }

  it("is deterministic (two renders, same markup)", () => {
    const props = { ...allHandlers, nameForUserId, ...viewers[0].props };
    expect(render(props)).toBe(render(props));
  });

  it("bare props: no callbacks at all", () => {
    for (const viewer of viewers) expect(render(viewer.props)).toMatchSnapshot(viewer.name);
  });

  it("pooled job: worker with and without Accept job", () => {
    const pooled = order({ status: "open", assigned_staff_id: null, property_name: "12 High St", unit_name: null });
    const base = { role: "maintenance" as const, viewerStaffId: 4, order: pooled, photos: [], history: history.slice(0, 1) };
    expect(render({ ...base, onAcceptJob: noop })).toMatchSnapshot("with accept");
    expect(render(base)).toMatchSnapshot("without accept");
  });

  it("busy, uploading and posting flags", () => {
    for (const viewer of viewers) {
      expect(render({ ...allHandlers, ...viewer.props, busy: true, uploading: true, posting: true })).toMatchSnapshot(
        viewer.name,
      );
    }
  });

  it("photos error, pending uploads and back label", () => {
    const pendingPhotos = [
      { key: "pending-1", name: "sink.jpg", previewUrl: "blob:one", status: "uploading" as const },
      { key: "pending-2", name: "pipe.jpg", previewUrl: null, status: "failed" as const },
    ];
    for (const viewer of viewers) {
      expect(
        render({ ...allHandlers, ...viewer.props, pendingPhotos, backLabel: "Calendar" }),
      ).toMatchSnapshot(`${viewer.name} pending`);
      expect(
        render({ ...allHandlers, ...viewer.props, photos: [], photosError: "We couldn't load the photos." }),
      ).toMatchSnapshot(`${viewer.name} photos error`);
    }
  });

  it("children render inside the page", () => {
    expect(render({ children: createElement("p", { id: "extra" }, "Extra node") })).toMatchSnapshot();
  });

  it("place fallbacks: common area and nothing readable", () => {
    expect(render({ order: order({ unit_name: null }) })).toMatchSnapshot("common area");
    expect(render({ order: order({ unit_name: null, property_name: null }) })).toMatchSnapshot("no place");
  });
});

describe("RequestDetailView extension slots (v2 cards)", () => {
  const banner = createElement("div", { "data-slot": "next-action" }, "Next: approve the price");
  const card = createElement("section", { "data-slot": "workflow" }, "Offer card");

  it("unset (or null) slots render exactly the locked markup", () => {
    const props = { ...allHandlers, nameForUserId, ...viewers[0].props };
    expect(render({ ...props, nextActionSlot: undefined, workflowSlot: undefined })).toBe(render(props));
    expect(render({ ...props, nextActionSlot: null, workflowSlot: null })).toBe(render(props));
  });

  it("nextActionSlot sits right under the request header, before the columns", () => {
    for (const viewer of viewers) {
      const html = render({ ...viewer.props, nextActionSlot: banner });
      expect(html.match(/data-slot="next-action"/g)).toHaveLength(1);
      const slot = html.indexOf('data-slot="next-action"');
      expect(slot).toBeGreaterThan(html.indexOf("Reported by"));
      expect(slot).toBeLessThan(html.indexOf("request-details-heading"));
    }
  });

  it("workflowSlot renders once, at the top of the side column, above Actions", () => {
    const admin = render({ ...allHandlers, ...viewers[0].props, workflowSlot: card });
    expect(admin.match(/data-slot="workflow"/g)).toHaveLength(1);
    expect(admin).toContain(
      '<div class="flex min-w-0 flex-col gap-4 md:gap-6 lg:col-start-2 lg:row-start-1"><section data-slot="workflow">Offer card</section><div class="hidden md:block"><aside aria-label="Actions"',
    );
    expect(admin.indexOf('data-slot="workflow"')).toBeLessThan(admin.indexOf("request-details-heading"));
    // Phone keeps its Actions copy at the end.
    expect(admin.match(/aria-label="Actions"/g)).toHaveLength(2);

    // Roles without an actions panel still get the side column for the card.
    const landlord = render({ ...viewers[2].props, workflowSlot: card });
    expect(landlord.match(/data-slot="workflow"/g)).toHaveLength(1);
    expect(landlord).not.toContain('aria-label="Actions"');
    expect(landlord).toContain('lg:col-start-2 lg:row-start-1"><section data-slot="workflow">');
  });
});
