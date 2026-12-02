import { describe, expect, it, vi } from "vitest";
import {
  CLIENT_INPUT_CODE,
  CLIENT_SCHEMA_CODE,
  createWorkflowApi,
  formatBps,
  isV2Workflow,
  isWorkflowError,
  markupArgsFromMode,
  pricingPreviewFromForm,
  toWorkflowError,
  WorkflowError,
  workflowApi,
  type PostgrestErrorLike,
  type RpcClient,
  type RpcResponse,
  type WorkflowApi,
  type WorkflowErrorKind,
} from "./maintenance-workflow";

// ── Fake client ──────────────────────────────────────────────────────────────

type Reply = RpcResponse | Error;

function fake(...replies: Reply[]) {
  const queue = [...replies];
  const rpc = vi.fn(async (_fn: string, _args?: Record<string, unknown>): Promise<RpcResponse> => {
    const next = queue.shift();
    if (next === undefined) throw new Error("fake client: no reply queued");
    if (next instanceof Error) throw next;
    return next;
  });
  const client: RpcClient = { rpc };
  return { api: createWorkflowApi(client), rpc };
}

const ok = (data: unknown): RpcResponse => ({ data, error: null, status: 200 });
const fail = (error: PostgrestErrorLike, status = 400): RpcResponse => ({ data: null, error, status });

const KEY = "0b5f6c1e-3a4d-4e8f-9a7b-1c2d3e4f5a6b";
const G = { expectedVersion: 7, idempotencyKey: KEY };
const GUARD_ARGS = { p_expected_version: 7, p_idempotency_key: KEY };

const envelope = (result: unknown = {}) => ({ request_id: 12, row_version: 8, work_stage: "reviewing", result });

async function caught(p: Promise<unknown>): Promise<WorkflowError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(WorkflowError);
    return e as WorkflowError;
  }
  throw new Error("expected the call to throw");
}

// ── Fixtures ─────────────────────────────────────────────────────────────────

const common = {
  request_id: 12,
  workflow_version: 2,
  work_stage: "reviewing",
  row_version: 7,
  my_action: null,
  waiting_on: "office",
  hold_kind: null,
  is_emergency: false,
  visit: { visit_no: 1, window_start: "2026-12-02T09:00:00Z", window_end: "2026-12-02T11:00:00Z", status: "planned" },
};

const version = {
  id: 31,
  request_id: 12,
  version_no: 1,
  kind: "initial",
  status: "proposed",
  currency: "USD",
  worker_comp_cents: 20000,
  materials_cents: 0,
  pass_through_cents: 0,
  fee_cents: 0,
  discount_cents: 0,
  tax_cents: 0,
  markup_base_cents: 20000,
  cost_cents: 20000,
  markup_bps: 2000,
  markup_source: "override",
  markup_cents: 4000,
  landlord_price_cents: 24000,
  is_override: false,
  override_reason: null,
  markup_flag: "in_band",
  band_min_bps: 1000,
  band_max_bps: 2000,
  gross_profit_cents: 4000,
  supersedes_id: null,
  landlord_id_snapshot: 3,
  scope_text_worker: "Fix the tap",
  scope_text_landlord: "Fix the tap",
  scope_hash: null,
  approved_at: null,
  created_by: "u-admin",
  created_at: "2026-12-01T10:00:00Z",
  idempotency_key: KEY,
  lines: [{ id: 1, version_id: 31, line_no: 1, kind: "labor", description: "Labour", amount_cents: 20000, markup_applies: true }],
  margin_bps: 1667,
  effective_markup_bps: 2000,
};

const adminView = {
  ...common,
  viewer_role: "admin",
  my_action: null,
  waiting_on: "worker",
  current_version_id: 31,
  approved_version_id: null,
  info_requested_from: null,
  emergency: null,
  versions: [version],
  offers: [
    {
      id: 41,
      request_id: 12,
      price_version_id: 31,
      staff_id: 5,
      currency: "USD",
      worker_amount_cents: 20000,
      status: "open",
      expires_at: "2026-12-02T10:00:00Z",
      created_at: "2026-12-01T10:00:00Z",
      events: [
        { id: 1, offer_id: 41, seq: 1, kind: "offer", actor_role: "admin", worker_amount_cents: 20000, reason: null, created_at: "2026-12-01T10:00:00Z" },
      ],
    },
  ],
  approvals: [],
  change_orders: [],
  events: [{ id: 9, request_id: 12, event_type: "offer_created", payload: { amount: 20000 }, created_at: "2026-12-01T10:00:00Z" }],
  markup_rule: { bps: 1500, min_bps: 1000, max_bps: 2000, source: "system_default" },
};

const workerView = {
  ...common,
  viewer_role: "worker",
  my_action: "respond_offer",
  waiting_on: null,
  my_offer: {
    offer_id: 41,
    status: "open",
    worker_amount_cents: 20000,
    expires_at: "2026-12-02T10:00:00Z",
    scope_text: "Fix the tap",
    events: [{ kind: "offer", worker_amount_cents: 20000, reason: null, actor_role: "admin", created_at: "2026-12-01T10:00:00Z" }],
  },
  my_change_orders: [],
  authorized: false,
};

const landlordView = {
  ...common,
  viewer_role: "landlord",
  my_action: "approve_price",
  waiting_on: null,
  my_approval: {
    approval_id: 51,
    status: "pending",
    kind: "initial",
    landlord_price_cents: 24000,
    previous_approved_cents: null,
    scope_text: "Fix the tap",
    expires_at: "2026-12-03T10:00:00Z",
  },
  approved_price_cents: null,
};

const tenantView = { ...common, viewer_role: "tenant", visit: null };

const offerRow = {
  offer_id: 41,
  request_id: 12,
  request_number: "MR-0012",
  title: "Leaking tap",
  category: "plumbing",
  area_label: "Elm Court, Springfield",
  worker_amount_cents: 20000,
  status: "open",
  expires_at: "2026-12-02T10:00:00Z",
  priority: "normal",
};

const approvalRow = {
  approval_id: 51,
  request_id: 12,
  request_number: "MR-0012",
  title: "Leaking tap",
  property_name: "Elm Court",
  unit_name: "2B",
  landlord_price_cents: 24000,
  kind: "change_order",
  expires_at: null,
  previous_approved_cents: 20000,
};

const queueRow = {
  request_id: 12,
  request_number: "MR-0012",
  title: "Leaking tap",
  work_stage: "reviewing",
  my_action: "price_and_offer",
  waiting_on: null,
  priority: "urgent",
  is_emergency: false,
  current_landlord_price_cents: null,
  markup_flag: null,
  updated_at: "2026-12-01T10:00:00Z",
};

const LINES = [{ kind: "labor" as const, description: " Labour ", amount_cents: 20000 }];
const SENT_LINES = [{ kind: "labor", description: "Labour", amount_cents: 20000 }];

// ── Every wrapper: rpc name, p_* args, parsed result ────────────────────────

interface Case {
  name: string;
  rpc: string;
  invoke: (api: WorkflowApi) => Promise<unknown>;
  args: Record<string, unknown>;
  data: unknown;
  expected: unknown;
  mutation: boolean;
}

const mutation = (
  name: string,
  rpc: string,
  invoke: (api: WorkflowApi) => Promise<unknown>,
  args: Record<string, unknown>,
  result: unknown = {},
  expectedResult: unknown = result,
): Case => ({
  name,
  rpc,
  invoke,
  args: { ...args, ...GUARD_ARGS },
  data: envelope(result),
  expected: envelope(expectedResult),
  mutation: true,
});

const CASES: Case[] = [
  {
    name: "getRequestWorkflow",
    rpc: "get_request_workflow",
    invoke: (a) => a.getRequestWorkflow(12),
    args: { p_request_id: 12 },
    data: tenantView,
    expected: tenantView,
    mutation: false,
  },
  {
    name: "listMyOffers",
    rpc: "list_my_offers",
    invoke: (a) => a.listMyOffers(),
    args: {},
    data: [offerRow],
    expected: [offerRow],
    mutation: false,
  },
  {
    name: "listMyPendingApprovals",
    rpc: "list_my_pending_approvals",
    invoke: (a) => a.listMyPendingApprovals(),
    args: {},
    data: [approvalRow],
    expected: [approvalRow],
    mutation: false,
  },
  {
    name: "adminWorkflowQueue",
    rpc: "admin_workflow_queue",
    invoke: (a) => a.adminWorkflowQueue("waiting_landlord"),
    args: { p_filter: "waiting_landlord" },
    data: [queueRow],
    expected: [queueRow],
    mutation: false,
  },
  mutation("mrTriage", "mr_triage", (a) => a.mrTriage({ requestId: 12, priority: "urgent", category: "plumbing", ...G }), {
    p_request_id: 12,
    p_priority: "urgent",
    p_category: "plumbing",
  }),
  mutation(
    "mrRequestInfo",
    "mr_request_info",
    (a) => a.mrRequestInfo({ requestId: 12, from: "tenant", question: "Which tap?", ...G }),
    { p_request_id: 12, p_from: "tenant", p_question: "Which tap?" },
  ),
  mutation("mrProvideInfo", "mr_provide_info", (a) => a.mrProvideInfo({ requestId: 12, answer: "Kitchen", ...G }), {
    p_request_id: 12,
    p_answer: "Kitchen",
  }),
  mutation(
    "mrCreateOffer",
    "mr_create_offer",
    (a) =>
      a.mrCreateOffer({
        requestId: 12,
        staffId: 5,
        lines: LINES,
        markupBps: 2000,
        note: "",
        scopeWorker: "Fix the tap",
        scopeLandlord: "Fix the kitchen tap",
        expiresAt: new Date("2026-12-02T10:00:00Z"),
        ...G,
      }),
    {
      p_request_id: 12,
      p_staff_id: 5,
      p_lines: SENT_LINES,
      p_markup_bps: 2000,
      p_markup_flat_cents: null,
      p_landlord_override_cents: null,
      p_note: null,
      p_scope_worker: "Fix the tap",
      p_scope_landlord: "Fix the kitchen tap",
      p_expires_at: "2026-12-02T10:00:00.000Z",
    },
    { version_id: 31, offer_id: 41 },
  ),
  mutation(
    "mrWorkerRespond",
    "mr_worker_respond",
    (a) => a.mrWorkerRespond({ offerId: 41, action: "counter", counterCents: 23000, reason: "Two taps", ...G }),
    { p_offer_id: 41, p_action: "counter", p_counter_cents: 23000, p_reason: "Two taps" },
  ),
  mutation(
    "mrAdminRespond",
    "mr_admin_respond",
    (a) => a.mrAdminRespond({ offerId: 41, action: "counter", compCents: 21500, markupFlatCents: 3000, ...G }),
    {
      p_offer_id: 41,
      p_action: "counter",
      p_comp_cents: 21500,
      p_markup_bps: null,
      p_markup_flat_cents: 3000,
      p_override_cents: null,
      p_reason: null,
    },
    { version_id: 32 },
  ),
  mutation(
    "mrWithdrawOffer",
    "mr_withdraw_offer",
    (a) => a.mrWithdrawOffer({ requestId: 12, reason: "Re-scope", ...G }),
    { p_request_id: 12, p_reason: "Re-scope" },
  ),
  mutation(
    "mrAdminReprice",
    "mr_admin_reprice",
    (a) => a.mrAdminReprice({ requestId: 12, overrideCents: 22000, reason: "Absorb", ...G }),
    { p_request_id: 12, p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: 22000, p_reason: "Absorb" },
    { version_id: 33, approval_id: 52 },
  ),
  mutation("mrReassign", "mr_reassign", (a) => a.mrReassign({ requestId: 12, ...G }), {
    p_request_id: 12,
    p_reason: null,
  }),
  mutation(
    "mrLandlordDecide",
    "mr_landlord_decide",
    (a) => a.mrLandlordDecide({ approvalId: 51, decision: "reconsider", note: "Too high", targetCents: 20000, ...G }),
    { p_approval_id: 51, p_decision: "reconsider", p_note: "Too high", p_target_cents: 20000 },
  ),
  mutation(
    "mrRecordVerbalApproval",
    "mr_record_verbal_approval",
    (a) => a.mrRecordVerbalApproval({ approvalId: 51, note: "Phoned 10:05", ...G }),
    { p_approval_id: 51, p_note: "Phoned 10:05" },
  ),
  mutation(
    "mrDeclareEmergency",
    "mr_declare_emergency",
    (a) => a.mrDeclareEmergency({ requestId: 12, reason: "Flooding", staffId: 5, lines: LINES, ...G }),
    { p_request_id: 12, p_reason: "Flooding", p_staff_id: 5, p_lines: SENT_LINES, p_until: null },
  ),
  mutation(
    "mrRatifyEmergency",
    "mr_ratify_emergency",
    (a) => a.mrRatifyEmergency({ approvalId: 51, decision: "dispute", note: "Not needed", ...G }),
    { p_approval_id: 51, p_decision: "dispute", p_note: "Not needed" },
  ),
  mutation(
    "mrScheduleVisit",
    "mr_schedule_visit",
    (a) =>
      a.mrScheduleVisit({ requestId: 12, windowStart: "2026-12-02T09:00:00Z", windowEnd: "2026-12-02T11:00:00Z", ...G }),
    { p_request_id: 12, p_window_start: "2026-12-02T09:00:00Z", p_window_end: "2026-12-02T11:00:00Z" },
  ),
  mutation("mrStartWork", "mr_start_work", (a) => a.mrStartWork({ requestId: 12, ...G }), { p_request_id: 12 }),
  mutation(
    "mrHold",
    "mr_hold",
    (a) => a.mrHold({ requestId: 12, holdKind: "parts", note: "Cartridge", followUp: "2026-12-05", ...G }),
    { p_request_id: 12, p_hold_kind: "parts", p_note: "Cartridge", p_follow_up: "2026-12-05" },
  ),
  mutation("mrResume", "mr_resume", (a) => a.mrResume({ requestId: 12, ...G }), { p_request_id: 12 }),
  mutation(
    "mrProposeChangeOrder",
    "mr_propose_change_order",
    (a) =>
      a.mrProposeChangeOrder({
        requestId: 12,
        scopeChange: "Replace valve",
        workerDeltaCents: 5000,
        materialsDeltaCents: -1000,
        reason: "Valve seized",
        ...G,
      }),
    {
      p_request_id: 12,
      p_scope_change: "Replace valve",
      p_worker_delta_cents: 5000,
      p_materials_delta_cents: -1000,
      p_reason: "Valve seized",
    },
    { change_order_id: 61 },
  ),
  mutation(
    "mrDecideChangeOrder",
    "mr_decide_change_order",
    (a) => a.mrDecideChangeOrder({ changeOrderId: 61, action: "accept", lines: LINES, markupBps: 1500, ...G }),
    {
      p_change_order_id: 61,
      p_action: "accept",
      p_lines: SENT_LINES,
      p_markup_bps: 1500,
      p_markup_flat_cents: null,
      p_override_cents: null,
      p_reason: null,
    },
    { version_id: 33, material: true },
  ),
  mutation(
    "mrMarkWorkComplete",
    "mr_mark_work_complete",
    (a) => a.mrMarkWorkComplete({ requestId: 12, notes: "Replaced washer", ...G }),
    { p_request_id: 12, p_notes: "Replaced washer", p_final_lines: null },
  ),
  mutation(
    "mrVerifyAndClose",
    "mr_verify_and_close",
    (a) => a.mrVerifyAndClose({ requestId: 12, note: "Looks good", ...G }),
    { p_request_id: 12, p_note: "Looks good" },
  ),
  mutation("mrReopen", "mr_reopen", (a) => a.mrReopen({ requestId: 12, reason: "Dripping again", ...G }), {
    p_request_id: 12,
    p_reason: "Dripping again",
  }),
  mutation(
    "mrCancel",
    "mr_cancel",
    (a) => a.mrCancel({ requestId: 12, cancelCode: "duplicate", note: "See MR-0011", feeCents: 0, ...G }),
    { p_request_id: 12, p_cancel_code: "duplicate", p_note: "See MR-0011", p_fee_cents: 0 },
  ),
];

describe("wrappers: one per RPC (contract §2, §3)", () => {
  it("covers every RPC in the contract", () => {
    const names = Object.keys(createWorkflowApi({ rpc: async () => ok(null) })).sort();
    expect(CASES.map((c) => c.name).sort()).toEqual(names);
    expect(names).toHaveLength(27);
    // The module's named exports are bound to the app client.
    for (const name of names) expect(typeof workflowApi[name as keyof WorkflowApi]).toBe("function");
  });

  for (const c of CASES) {
    describe(c.name, () => {
      it(`calls ${c.rpc} with p_* args and returns the parsed response`, async () => {
        const { api, rpc } = fake(ok(c.data));
        await expect(c.invoke(api)).resolves.toEqual(c.expected);
        expect(rpc).toHaveBeenCalledTimes(1);
        expect(rpc).toHaveBeenCalledWith(c.rpc, c.args);
      });

      it("maps a server error to a WorkflowError carrying the rpc name", async () => {
        const { api } = fake(fail({ code: "P0001", hint: "SUPERSEDED", message: "stale" }));
        const err = await caught(c.invoke(api));
        expect(err.kind).toBe("superseded");
        expect(err.rpc).toBe(c.rpc);
      });

      it("rejects a response that does not match the contract", async () => {
        const bad = c.mutation ? { ...envelope(), work_stage: "nope" } : { nope: true };
        const { api } = fake(ok(bad));
        const err = await caught(c.invoke(api));
        expect(err).toMatchObject({ kind: "unknown", code: CLIENT_SCHEMA_CODE, rpc: c.rpc });
        expect(err.issues?.length).toBeGreaterThan(0);
      });

      it("retries a 40001 once, then succeeds", async () => {
        const { api, rpc } = fake(fail({ code: "40001", message: "could not serialize access" }), ok(c.data));
        await expect(c.invoke(api)).resolves.toEqual(c.expected);
        expect(rpc).toHaveBeenCalledTimes(2);
        expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0]);
      });

      if (c.mutation) {
        it("refuses a malformed guard without calling the server", async () => {
          const { rpc } = fake();
          const client: RpcClient = { rpc };
          const api = createWorkflowApi(client);
          // Re-run the case with a bad key by intercepting the args: swap in a broken guard.
          const badKeyApi = new Proxy(api, {
            get(target, prop) {
              const fn = target[prop as keyof WorkflowApi] as (p: Record<string, unknown>) => Promise<unknown>;
              return (p: Record<string, unknown>) => fn({ ...p, idempotencyKey: "not-a-uuid" });
            },
          });
          const err = await caught(c.invoke(badKeyApi));
          expect(err).toMatchObject({ kind: "invalid_input", field: "idempotencyKey", code: CLIENT_INPUT_CODE });
          expect(rpc).not.toHaveBeenCalled();
        });
      }
    });
  }
});

// ── Error mapping (§0.2) ─────────────────────────────────────────────────────

describe("error mapping (contract §0.2)", () => {
  const table: [string, PostgrestErrorLike, WorkflowErrorKind, number?][] = [
    ["P0001 SUPERSEDED", { code: "P0001", hint: "SUPERSEDED", message: "stale" }, "superseded"],
    ["P0001 INVALID_TRANSITION", { code: "P0001", hint: "INVALID_TRANSITION", message: "x" }, "invalid_transition"],
    ["P0001 NEEDS_APPROVAL", { code: "P0001", hint: "NEEDS_APPROVAL", message: "x" }, "needs_approval"],
    ["P0001 OVER_EMERGENCY_CAP", { code: "P0001", hint: "OVER_EMERGENCY_CAP", message: "x" }, "over_emergency_cap"],
    ["P0001 OFFER_CLOSED", { code: "P0001", hint: "OFFER_CLOSED", message: "x" }, "offer_closed"],
    ["P0001 NOT_V2", { code: "P0001", hint: "NOT_V2", message: "x" }, "not_v2"],
    ["P0001 FEATURE_OFF", { code: "P0001", hint: "FEATURE_OFF", message: "x" }, "feature_off"],
    ["P0001 hint in other case / padded", { code: "P0001", hint: " superseded ", message: "x" }, "superseded"],
    ["P0001 unknown hint", { code: "P0001", hint: "SOMETHING_NEW", message: "x" }, "unknown"],
    ["P0001 no hint", { code: "P0001", hint: null, message: "x" }, "unknown"],
    ["42501", { code: "42501", message: "permission denied" }, "forbidden"],
    ["PGRST301 (JWT)", { code: "PGRST301", message: "JWT expired" }, "forbidden"],
    ["P0002", { code: "P0002", message: "not found" }, "not_found"],
    ["22023", { code: "22023", hint: "p_counter_cents", message: "bad" }, "invalid_input"],
    ["fetch failure (status 0)", { code: "", hint: "", message: "TypeError: Failed to fetch" }, "network", 0],
    ["fetch failure message only", { code: "", message: "FetchError: socket hang up" }, "network"],
    ["other SQLSTATE", { code: "XX000", message: "internal" }, "unknown", 500],
    ["empty code with an HTTP status", { code: "", message: "Bad gateway" }, "unknown", 502],
  ];

  for (const [label, error, kind, status] of table) {
    it(`${label} → ${kind}`, async () => {
      const { api, rpc } = fake(fail(error, status ?? 400));
      const err = await caught(api.mrStartWork({ requestId: 12, ...G }));
      expect(err.kind).toBe(kind);
      expect(err.code).toBe(error.code);
      expect(rpc).toHaveBeenCalledTimes(1);
      expect(isWorkflowError(err, kind)).toBe(true);
    });
  }

  it("22023: field comes from the HINT, without a leading p_", async () => {
    const { api } = fake(fail({ code: "22023", hint: "p_counter_cents", message: "Counter must be positive" }));
    const err = await caught(api.mrWorkerRespond({ offerId: 41, action: "counter", counterCents: 1, reason: "x", ...G }));
    expect(err).toMatchObject({ kind: "invalid_input", field: "counter_cents", message: "Counter must be positive" });
  });

  it("22023 without a HINT (e.g. idempotency key reused) has no field", async () => {
    const { api } = fake(fail({ code: "22023", hint: "", message: "Idempotency key reused" }));
    const err = await caught(api.mrStartWork({ requestId: 12, ...G }));
    expect(err.kind).toBe("invalid_input");
    expect(err.field).toBeUndefined();
  });

  it("the field is only set for invalid input", () => {
    expect(toWorkflowError({ code: "P0001", hint: "SUPERSEDED", message: "x" }).field).toBeUndefined();
  });

  it("a thrown transport error is a network error", async () => {
    const { api } = fake(new TypeError("Failed to fetch"));
    const err = await caught(api.getRequestWorkflow(12));
    expect(err.kind).toBe("network");
    expect(err.cause).toBeInstanceOf(TypeError);
  });

  it("40001 twice in a row → serialization (no third attempt)", async () => {
    const s = fail({ code: "40001", message: "could not serialize access" });
    const { api, rpc } = fake(s, s, ok(envelope()));
    const err = await caught(api.mrStartWork({ requestId: 12, ...G }));
    expect(err.kind).toBe("serialization");
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("40001 then another error → that error", async () => {
    const { api, rpc } = fake(
      fail({ code: "40001", message: "retry" }),
      fail({ code: "P0001", hint: "SUPERSEDED", message: "stale" }),
    );
    expect((await caught(api.mrStartWork({ requestId: 12, ...G }))).kind).toBe("superseded");
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("other errors are not retried", async () => {
    const { api, rpc } = fake(fail({ code: "P0001", hint: "INVALID_TRANSITION", message: "no" }));
    await caught(api.mrStartWork({ requestId: 12, ...G }));
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("shouldRefetch is set for superseded / invalid transition / offer closed", () => {
    const k = (hint: string) => toWorkflowError({ code: "P0001", hint, message: "x" }).shouldRefetch;
    expect(k("SUPERSEDED")).toBe(true);
    expect(k("INVALID_TRANSITION")).toBe(true);
    expect(k("OFFER_CLOSED")).toBe(true);
    expect(k("NEEDS_APPROVAL")).toBe(false);
    expect(k("FEATURE_OFF")).toBe(false);
  });

  it("keeps a fallback message when the server sends none", () => {
    expect(toWorkflowError({ code: "XX000", message: "" }).message).toBe("The request failed.");
  });
});

// ── Cents and input validation ───────────────────────────────────────────────

describe("cents validation (Number.isSafeInteger)", () => {
  const notCents = [12.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1];

  for (const bad of notCents) {
    it(`refuses counterCents = ${bad} without calling the server`, async () => {
      const { api, rpc } = fake();
      const err = await caught(api.mrWorkerRespond({ offerId: 41, action: "counter", counterCents: bad, reason: "x", ...G }));
      expect(err).toMatchObject({ kind: "invalid_input", field: "counterCents", code: CLIENT_INPUT_CODE });
      expect(rpc).not.toHaveBeenCalled();
    });
  }

  it("refuses a negative price but accepts negative change-order deltas", async () => {
    const { api, rpc } = fake(ok(envelope({ change_order_id: 61 })));
    expect((await caught(api.mrCancel({ requestId: 12, cancelCode: "other", feeCents: -1, ...G }))).field).toBe("feeCents");
    await expect(
      api.mrProposeChangeOrder({ requestId: 12, scopeChange: "Less work", workerDeltaCents: -500, materialsDeltaCents: 0, ...G }),
    ).resolves.toMatchObject({ result: { change_order_id: 61 } });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("checks every price line's amount", async () => {
    const { api, rpc } = fake();
    const err = await caught(
      api.mrCreateOffer({
        requestId: 12,
        staffId: 5,
        lines: [
          { kind: "labor", amount_cents: 20000 },
          { kind: "materials", amount_cents: 99.99 },
        ],
        ...G,
      }),
    );
    expect(err.field).toBe("lines[1].amount_cents");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses an unknown line kind and a non-boolean markup_applies", async () => {
    const { api } = fake();
    const badKind = await caught(
      api.mrDeclareEmergency({
        requestId: 12,
        reason: "Leak",
        staffId: 5,
        lines: [{ kind: "bribe" as "labor", amount_cents: 1 }],
        ...G,
      }),
    );
    expect(badKind.field).toBe("lines[0].kind");
    const badApplies = await caught(
      api.mrDeclareEmergency({
        requestId: 12,
        reason: "Leak",
        staffId: 5,
        lines: [{ kind: "labor", amount_cents: 1, markup_applies: "yes" as unknown as boolean }],
        ...G,
      }),
    );
    expect(badApplies.field).toBe("lines[0].markup_applies");
  });

  it("refuses both a markup rate and a flat markup", async () => {
    const { api, rpc } = fake();
    const err = await caught(
      api.mrCreateOffer({ requestId: 12, staffId: 5, lines: LINES, markupBps: 1500, markupFlatCents: 3000, ...G }),
    );
    expect(err.field).toBe("markup");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses a markup rate outside 0–10000 bps", async () => {
    const { api } = fake();
    expect((await caught(api.mrCreateOffer({ requestId: 12, staffId: 5, lines: LINES, markupBps: 10001, ...G }))).field).toBe(
      "markupBps",
    );
  });

  it("requires a counter amount and reason for a counter, and a reason for ask", async () => {
    const { api } = fake();
    expect((await caught(api.mrWorkerRespond({ offerId: 41, action: "counter", reason: "x", ...G }))).field).toBe("counterCents");
    expect((await caught(api.mrWorkerRespond({ offerId: 41, action: "counter", counterCents: 1, ...G }))).field).toBe("reason");
    expect((await caught(api.mrWorkerRespond({ offerId: 41, action: "ask", reason: "  ", ...G }))).field).toBe("reason");
  });

  it("drops a stray counter amount on accept and sends nulls for absent args", async () => {
    const { api, rpc } = fake(ok(envelope()));
    await api.mrWorkerRespond({ offerId: 41, action: "accept", counterCents: 999, ...G });
    expect(rpc).toHaveBeenCalledWith("mr_worker_respond", {
      p_offer_id: 41,
      p_action: "accept",
      p_counter_cents: null,
      p_reason: null,
      ...GUARD_ARGS,
    });
  });

  it("requires a target and a note to request reconsideration", async () => {
    const { api } = fake();
    expect((await caught(api.mrLandlordDecide({ approvalId: 51, decision: "reconsider", note: "High", ...G }))).field).toBe(
      "targetCents",
    );
    expect(
      (await caught(api.mrLandlordDecide({ approvalId: 51, decision: "reconsider", targetCents: 100, ...G }))).field,
    ).toBe("note");
  });

  it("validates ids, enum values, dates and the visit window", async () => {
    const { api, rpc } = fake();
    expect((await caught(api.getRequestWorkflow(0))).field).toBe("requestId");
    expect((await caught(api.adminWorkflowQueue("everything" as "all_open"))).field).toBe("filter");
    expect((await caught(api.mrHold({ requestId: 12, holdKind: "change_order" as "parts", ...G }))).field).toBe("holdKind");
    expect((await caught(api.mrHold({ requestId: 12, holdKind: "parts", followUp: "5 Dec", ...G }))).field).toBe("followUp");
    expect(
      (await caught(api.mrScheduleVisit({ requestId: 12, windowStart: "2026-12-02T11:00:00Z", windowEnd: "2026-12-02T09:00:00Z", ...G })))
        .field,
    ).toBe("windowEnd");
    expect(
      (await caught(api.mrScheduleVisit({ requestId: 12, windowStart: "not a date", windowEnd: "2026-12-02T09:00:00Z", ...G }))).field,
    ).toBe("windowStart");
    expect((await caught(api.mrCancel({ requestId: 12, cancelCode: "bored" as "other", ...G }))).field).toBe("cancelCode");
    expect((await caught(api.mrStartWork({ requestId: 12, expectedVersion: 1.5, idempotencyKey: KEY }))).field).toBe(
      "expectedVersion",
    );
    expect(rpc).not.toHaveBeenCalled();
  });

  it("adminWorkflowQueue defaults to needs_office", async () => {
    const { api, rpc } = fake(ok([]));
    await api.adminWorkflowQueue();
    expect(rpc).toHaveBeenCalledWith("admin_workflow_queue", { p_filter: "needs_office" });
  });
});

// ── Response parsing ─────────────────────────────────────────────────────────

describe("get_request_workflow parsing", () => {
  const read = async (data: unknown) => fake(ok(data)).api.getRequestWorkflow(12);

  it("parses the v1 short form", async () => {
    const view = await read({ request_id: 12, workflow_version: 1 });
    expect(view).toEqual({ request_id: 12, workflow_version: 1 });
    expect(isV2Workflow(view)).toBe(false);
  });

  it("parses each role's view (discriminated on viewer_role)", async () => {
    for (const data of [adminView, workerView, landlordView, tenantView]) {
      const view = await read(data);
      expect(isV2Workflow(view)).toBe(true);
      expect(view).toEqual(data);
    }
  });

  it("admin: normalises offer_id / approval_id / change_order_id to id", async () => {
    const view = await read({
      ...adminView,
      offers: [{ ...adminView.offers[0], id: undefined, offer_id: 41 }],
      approvals: [
        {
          approval_id: 51,
          price_version_id: 31,
          landlord_price_cents: 24000,
          status: "pending",
          expires_at: null,
          created_at: "2026-12-01T10:00:00Z",
        },
      ],
      change_orders: [
        {
          change_order_id: 61,
          scope_change: "Valve",
          worker_delta_cents: 5000,
          materials_delta_cents: 0,
          reason: null,
          status: "proposed",
          created_at: "2026-12-01T10:00:00Z",
        },
      ],
    });
    if (view.workflow_version !== 2 || view.viewer_role !== "admin") throw new Error("expected admin view");
    expect(view.offers[0].id).toBe(41);
    expect(view.approvals[0].id).toBe(51);
    expect(view.change_orders[0].id).toBe(61);
  });

  it("tenant: money keys are stripped, landlord is never a waiting_on, owner actions are refused", async () => {
    const leaky = await read({ ...tenantView, approved_price_cents: 24000, my_approval: { landlord_price_cents: 1 } });
    expect(leaky).not.toHaveProperty("approved_price_cents");
    expect(leaky).not.toHaveProperty("my_approval");
    expect(JSON.stringify(leaky)).not.toMatch(/cents|price/);

    await expect(read({ ...tenantView, waiting_on: "landlord" })).rejects.toMatchObject({ code: CLIENT_SCHEMA_CODE });
    await expect(read({ ...tenantView, my_action: "approve_price" })).rejects.toMatchObject({ code: CLIENT_SCHEMA_CODE });
  });

  it("worker: landlord is never a waiting_on, and non-worker actions are refused", async () => {
    await expect(read({ ...workerView, waiting_on: "landlord" })).rejects.toMatchObject({ code: CLIENT_SCHEMA_CODE });
    await expect(read({ ...workerView, my_action: "approve_price" })).rejects.toMatchObject({ code: CLIENT_SCHEMA_CODE });
    await expect(read({ ...workerView, my_action: "triage" })).rejects.toMatchObject({ code: CLIENT_SCHEMA_CODE });
    await expect(read({ ...workerView, my_action: "respond_offer" })).resolves.toMatchObject({ my_action: "respond_offer" });
  });

  it("landlord: non-landlord actions are refused", async () => {
    await expect(read({ ...landlordView, my_action: "respond_offer" })).rejects.toMatchObject({ code: CLIENT_SCHEMA_CODE });
    await expect(read({ ...landlordView, my_action: "triage" })).rejects.toMatchObject({ code: CLIENT_SCHEMA_CODE });
    await expect(read({ ...landlordView, my_action: "ratify_emergency" })).resolves.toMatchObject({
      my_action: "ratify_emergency",
    });
  });

  it("rejects non-integer or unsafe cents in a response", async () => {
    const withPrice = (cents: number) => ({ ...landlordView, approved_price_cents: cents });
    await expect(read(withPrice(240.5))).rejects.toMatchObject({ kind: "unknown", code: CLIENT_SCHEMA_CODE });
    await expect(read(withPrice(2 ** 53))).rejects.toMatchObject({ code: CLIENT_SCHEMA_CODE });
    await expect(read(withPrice(24000))).resolves.toMatchObject({ approved_price_cents: 24000 });
    await expect(read({ ...landlordView, approved_price_cents: "24000" })).rejects.toBeInstanceOf(WorkflowError);
  });

  it("rejects an unknown viewer_role, stage or action code", async () => {
    await expect(read({ ...tenantView, viewer_role: "maintenance" })).rejects.toBeInstanceOf(WorkflowError);
    await expect(read({ ...tenantView, work_stage: "done" })).rejects.toBeInstanceOf(WorkflowError);
    await expect(read({ ...adminView, my_action: "dance" })).rejects.toBeInstanceOf(WorkflowError);
    await expect(read(null)).rejects.toBeInstanceOf(WorkflowError);
  });
});

describe("list parsing", () => {
  it("reads a SQL NULL (no rows) as []", async () => {
    await expect(fake(ok(null)).api.listMyOffers()).resolves.toEqual([]);
    await expect(fake(ok(null)).api.listMyPendingApprovals()).resolves.toEqual([]);
    await expect(fake(ok(null)).api.adminWorkflowQueue()).resolves.toEqual([]);
  });

  it("rejects a malformed row", async () => {
    await expect(fake(ok([{ ...offerRow, worker_amount_cents: 1.5 }])).api.listMyOffers()).rejects.toMatchObject({
      code: CLIENT_SCHEMA_CODE,
    });
    await expect(fake(ok([{ ...queueRow, markup_flag: "spicy" }])).api.adminWorkflowQueue()).rejects.toMatchObject({
      code: CLIENT_SCHEMA_CODE,
    });
  });
});

describe("mutation envelope", () => {
  it("defaults a missing / null result to {}", async () => {
    const { api } = fake(ok({ request_id: 12, row_version: 8, work_stage: "in_progress", result: null }));
    await expect(api.mrStartWork({ requestId: 12, ...G })).resolves.toEqual({
      request_id: 12,
      row_version: 8,
      work_stage: "in_progress",
      result: {},
    });
  });

  it("requires the RPC-specific result keys", async () => {
    const { api } = fake(ok(envelope({ version_id: 31 })));
    const err = await caught(api.mrCreateOffer({ requestId: 12, staffId: 5, lines: LINES, ...G }));
    expect(err.code).toBe(CLIENT_SCHEMA_CODE);
  });

  it("decide change order: accept requires `material`, reject does not", async () => {
    const accept = fake(ok(envelope({ version_id: 33 })));
    await expect(
      accept.api.mrDecideChangeOrder({ changeOrderId: 61, action: "accept", lines: LINES, ...G }),
    ).rejects.toMatchObject({ code: CLIENT_SCHEMA_CODE });
    const reject = fake(ok(envelope({})));
    await expect(reject.api.mrDecideChangeOrder({ changeOrderId: 61, action: "reject", ...G })).resolves.toMatchObject({
      result: {},
    });
    expect(reject.rpc.mock.calls[0][1]).toMatchObject({ p_lines: null });
  });

  it("rejects a non-integer row_version", async () => {
    const { api } = fake(ok({ ...envelope(), row_version: "8" }));
    expect((await caught(api.mrResume({ requestId: 12, ...G }))).code).toBe(CLIENT_SCHEMA_CODE);
  });
});

// ── Pricing preview (plan §11) ───────────────────────────────────────────────

describe("pricingPreviewFromForm", () => {
  it("worked example: $200 at 20% → $240.00, profit $40.00, margin 16.67%, markup 20%", () => {
    const p = pricingPreviewFromForm([{ kind: "labor", amount_cents: 20000 }], { mode: "percent", bps: 2000 });
    if (!p.ok) throw new Error(p.error);
    expect(p).toMatchObject({
      priceCents: 24000,
      price: "$240.00",
      profitCents: 4000,
      profit: "$40.00",
      marginBps: 1667,
      margin: "16.67%",
      effectiveMarkupBps: 2000,
      effectiveMarkup: "20%",
      isOverride: false,
      flag: { code: "in_band", tone: "neutral" },
    });
  });

  it("maps each flag to its colour token", () => {
    const labor = [{ kind: "labor" as const, amount_cents: 20000 }];
    const tone = (mode: Parameters<typeof pricingPreviewFromForm>[1], override?: number) => {
      const p = pricingPreviewFromForm(labor, mode, override);
      if (!p.ok) throw new Error(p.error);
      return [p.flag.code, p.flag.tone];
    };
    expect(tone({ mode: "percent", bps: 1500 })).toEqual(["in_band", "neutral"]);
    expect(tone({ mode: "percent", bps: 2500 })).toEqual(["out_of_band", "hint"]);
    expect(tone({ mode: "percent", bps: 500 })).toEqual(["out_of_band", "hint"]);
    expect(tone({ mode: "percent", bps: 4000 })).toEqual(["above_35", "highlight"]);
    expect(tone({ mode: "flat", cents: 10000 })).toEqual(["above_35", "highlight"]);
    expect(tone({ mode: "percent", bps: 1500 }, 15000)).toEqual(["below_cost", "danger"]);
  });

  it("an override below cost shows negative profit and margin", () => {
    const p = pricingPreviewFromForm([{ kind: "labor", amount_cents: 20000 }], { mode: "rule", bps: 1500 }, 15000);
    if (!p.ok) throw new Error(p.error);
    expect(p).toMatchObject({ price: "$150.00", profit: "-$50.00", isOverride: true, margin: "-33.33%" });
  });

  it("zero cost shows dashes for margin and markup", () => {
    const p = pricingPreviewFromForm([], { mode: "percent", bps: 1500 });
    if (!p.ok) throw new Error(p.error);
    expect(p).toMatchObject({ price: "$0.00", margin: "—", effectiveMarkup: "—" });
  });

  it("returns an error (never throws) for input the database would refuse", () => {
    const bad = pricingPreviewFromForm([{ kind: "labor", amount_cents: 1.5 }], { mode: "percent", bps: 1500 });
    expect(bad).toEqual({ ok: false, error: "amount_cents must be a whole number of cents" });
    expect(pricingPreviewFromForm([], { mode: "percent", bps: 20000 }).ok).toBe(false);
  });

  it("markupArgsFromMode: rule sends neither rate nor flat", () => {
    expect(markupArgsFromMode({ mode: "percent", bps: 2000 })).toEqual({ markupBps: 2000, markupFlatCents: null });
    expect(markupArgsFromMode({ mode: "flat", cents: 3000 })).toEqual({ markupBps: null, markupFlatCents: 3000 });
    expect(markupArgsFromMode({ mode: "rule", bps: 1500 })).toEqual({ markupBps: null, markupFlatCents: null });
  });

  it("formatBps trims trailing zeros", () => {
    expect([formatBps(2000), formatBps(1667), formatBps(1650), formatBps(5), formatBps(-500), formatBps(null)]).toEqual([
      "20%",
      "16.67%",
      "16.5%",
      "0.05%",
      "-5%",
      "—",
    ]);
  });
});
