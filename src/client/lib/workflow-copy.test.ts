import { describe, expect, it } from "vitest";
import {
  APPROVAL_KINDS,
  APPROVAL_STATUSES,
  HOLD_KINDS,
  MY_ACTIONS,
  OFFER_STATUSES,
  TENANT_ACTIONS,
  TENANT_WAITING_ON,
  VIEWER_ROLES,
  WAITING_ON,
  WORK_STAGES,
  WORKER_WAITING_ON,
  type HoldKind,
  type MyAction,
  type ViewerRole,
  type WaitingOn,
  type WorkStage,
} from "./maintenance-workflow";
import {
  nextActionCopy,
  stageLabel,
  TENANT_STEPS,
  tenantStepper,
  type NextActionCopy,
  type NextActionOptions,
  type NextActionView,
} from "./workflow-copy";

const TENANT_FORBIDDEN = /landlord|owner|price|approv|\$|cost|quote/i;
const WORKER_FORBIDDEN = /landlord|owner/i;
const OPTIONS: NextActionOptions[] = [{}, { superseded: true }, { expired: true }];

function text(copy: NextActionCopy): string {
  return [copy.title, copy.detail ?? "", copy.ctaLabel ?? ""].join(" | ");
}

const base = (role: ViewerRole, over: Partial<NextActionView> = {}): NextActionView => ({
  viewer_role: role,
  work_stage: "reviewing",
  my_action: null,
  waiting_on: null,
  hold_kind: null,
  is_emergency: false,
  ...over,
});

function* views(
  role: ViewerRole,
  actions: readonly (MyAction | null)[],
  waits: readonly (WaitingOn | null)[],
  extras: Partial<NextActionView>[] = [{}],
): Generator<NextActionView> {
  for (const work_stage of WORK_STAGES) {
    for (const my_action of actions) {
      for (const waiting_on of waits) {
        for (const hold_kind of [...HOLD_KINDS, null] as (HoldKind | null)[]) {
          for (const is_emergency of [false, true]) {
            for (const extra of extras) {
              yield { viewer_role: role, work_stage, my_action, waiting_on, hold_kind, is_emergency, ...extra };
            }
          }
        }
      }
    }
  }
}

describe("tenant copy is role-safe (exhaustive)", () => {
  it("never mentions landlord, owner, price, approval, money, cost or quote", () => {
    let checked = 0;
    for (const view of views("tenant", [...TENANT_ACTIONS, null], [...TENANT_WAITING_ON, null])) {
      for (const opts of OPTIONS) {
        const copy = nextActionCopy(view, opts);
        expect(text(copy), JSON.stringify({ view, opts })).not.toMatch(TENANT_FORBIDDEN);
        expect(copy.title.length).toBeGreaterThan(0);
        checked += 1;
      }
    }
    // 9 stages × 3 actions × 3 waits × 5 holds × 2 emergency × 3 states
    expect(checked).toBe(9 * 3 * 3 * 5 * 2 * 3);
  });

  it("stage labels and stepper labels are role-safe too", () => {
    for (const stage of WORK_STAGES) {
      expect(stageLabel(stage, "tenant")).not.toMatch(TENANT_FORBIDDEN);
      for (const step of tenantStepper(stage).steps) expect(step.label).not.toMatch(TENANT_FORBIDDEN);
    }
  });
});

describe("worker copy never mentions the landlord or owner (exhaustive)", () => {
  it("holds for every stage, action, wait, hold, emergency, offer status and state", () => {
    const offers: Partial<NextActionView>[] = [{}, { my_offer: null }, ...OFFER_STATUSES.map((status) => ({ my_offer: { status } }))];
    let checked = 0;
    for (const view of views("worker", [...MY_ACTIONS, null], [...WORKER_WAITING_ON, null], offers)) {
      for (const opts of OPTIONS) {
        const copy = nextActionCopy(view, opts);
        if (WORKER_FORBIDDEN.test(text(copy))) {
          throw new Error(`worker copy leaks: ${text(copy)} for ${JSON.stringify({ view, opts })}`);
        }
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(100_000);
    for (const stage of WORK_STAGES) expect(stageLabel(stage, "worker")).not.toMatch(WORKER_FORBIDDEN);
  });
});

describe("every role gets copy for every combination", () => {
  it("returns a valid tone and a non-empty title", () => {
    const tones = new Set(["act", "wait", "warn", "done"]);
    for (const role of VIEWER_ROLES) {
      const approvals: Partial<NextActionView>[] =
        role === "landlord"
          ? [{}, ...APPROVAL_STATUSES.flatMap((status) => APPROVAL_KINDS.map((kind) => ({ my_approval: { status, kind } })))]
          : [{}];
      for (const view of views(role, [...MY_ACTIONS, null], [...WAITING_ON, null], approvals)) {
        const copy = nextActionCopy(view);
        const valid = tones.has(copy.tone) && copy.title.trim() !== "" && (copy.tone !== "act" || !!copy.ctaLabel);
        if (!valid) throw new Error(`bad copy ${JSON.stringify(copy)} for ${JSON.stringify(view)}`);
      }
    }
  });
});

describe("tenant copy", () => {
  it("answer_info and confirm_fix are actions with a CTA", () => {
    expect(nextActionCopy(base("tenant", { my_action: "answer_info" }))).toMatchObject({ tone: "act", ctaLabel: "Answer" });
    expect(nextActionCopy(base("tenant", { work_stage: "work_completed", my_action: "confirm_fix" }))).toMatchObject({
      tone: "act",
      title: "Is it fixed?",
    });
  });

  it("waits on the office or the technician", () => {
    expect(nextActionCopy(base("tenant", { waiting_on: "office" }))).toMatchObject({
      tone: "wait",
      title: "We're reviewing your request",
      detail: "Our office is on it.",
    });
    expect(nextActionCopy(base("tenant", { work_stage: "in_progress", waiting_on: "worker" })).detail).toBe(
      "Your technician is on it.",
    );
  });

  it("authorized reads as scheduling, not as an approval", () => {
    expect(nextActionCopy(base("tenant", { work_stage: "authorized", waiting_on: "office" })).title).toBe(
      "Getting your visit scheduled",
    );
  });

  it("a change-order hold says nothing about the change", () => {
    const copy = nextActionCopy(base("tenant", { work_stage: "on_hold", hold_kind: "change_order", waiting_on: "office" }));
    expect(copy.title).toBe("Work is paused");
    expect(text(copy)).not.toMatch(/change order/i);
  });

  it("closed and cancelled are done", () => {
    expect(nextActionCopy(base("tenant", { work_stage: "closed" })).tone).toBe("done");
    expect(nextActionCopy(base("tenant", { work_stage: "cancelled" })).title).toBe("Request cancelled");
  });
});

describe("worker copy", () => {
  it("maps each worker action to a CTA", () => {
    const cta = (my_action: MyAction, over: Partial<NextActionView> = {}) =>
      nextActionCopy(base("worker", { my_action, ...over })).ctaLabel;
    expect(cta("respond_offer")).toBe("Review offer");
    expect(cta("answer_info")).toBe("Reply");
    expect(cta("start_work", { work_stage: "scheduled" })).toBe("Start work");
    expect(cta("complete_work", { work_stage: "in_progress" })).toBe("Mark complete");
    expect(cta("resume_work", { work_stage: "on_hold", hold_kind: "parts" })).toBe("Resume work");
  });

  it("an accepted offer waits on the office (never the landlord)", () => {
    const copy = nextActionCopy(base("worker", { waiting_on: "office", my_offer: { status: "accepted" } }));
    expect(copy).toMatchObject({ tone: "wait", title: "Waiting for the office" });
  });

  it("has its own expired and superseded copy", () => {
    expect(nextActionCopy(base("worker", { my_offer: { status: "expired" } }))).toMatchObject({
      tone: "warn",
      title: "This offer expired",
    });
    expect(nextActionCopy(base("worker", { my_offer: { status: "superseded" } }))).toMatchObject({
      tone: "warn",
      title: "This offer was replaced",
    });
    expect(nextActionCopy(base("worker", { my_offer: { status: "withdrawn" } })).title).toBe("This offer was replaced");
    expect(nextActionCopy(base("worker"), { superseded: true }).title).toBe("This offer was replaced");
    expect(nextActionCopy(base("worker"), { expired: true }).title).toBe("This offer expired");
  });

  it("a new open offer wins over an older expired one", () => {
    const copy = nextActionCopy(base("worker", { my_action: "respond_offer", my_offer: { status: "expired" } }));
    expect(copy.tone).toBe("act");
  });

  it("a change-order hold says work is blocked", () => {
    expect(nextActionCopy(base("worker", { work_stage: "on_hold", hold_kind: "change_order" })).detail).toMatch(/blocked/);
  });
});

describe("landlord copy", () => {
  it("approve_price distinguishes a change-order re-approval", () => {
    expect(
      nextActionCopy(base("landlord", { my_action: "approve_price", my_approval: { status: "pending", kind: "initial" } })),
    ).toMatchObject({ tone: "act", title: "A repair price needs your approval", ctaLabel: "Review price" });
    expect(
      nextActionCopy(
        base("landlord", {
          work_stage: "on_hold",
          hold_kind: "change_order",
          my_action: "approve_price",
          my_approval: { status: "pending", kind: "change_order" },
        }),
      ).title,
    ).toBe("A price change needs your approval");
  });

  it("ratify_emergency is an action", () => {
    expect(nextActionCopy(base("landlord", { my_action: "ratify_emergency", is_emergency: true })).ctaLabel).toBe("Review");
  });

  it("an expired or superseded approval has its own copy", () => {
    expect(nextActionCopy(base("landlord", { my_approval: { status: "expired", kind: "initial" } })).title).toBe(
      "This approval request expired",
    );
    expect(nextActionCopy(base("landlord", { my_approval: { status: "superseded", kind: "initial" } })).tone).toBe("warn");
  });
});

describe("admin copy", () => {
  it("maps admin actions and waiting parties", () => {
    expect(nextActionCopy(base("admin", { work_stage: "submitted", my_action: "triage" })).ctaLabel).toBe("Triage");
    expect(nextActionCopy(base("admin", { my_action: "price_and_offer" })).ctaLabel).toBe("Create offer");
    expect(nextActionCopy(base("admin", { work_stage: "work_completed", my_action: "verify_completion" })).ctaLabel).toBe(
      "Verify & close",
    );
    expect(nextActionCopy(base("admin", { waiting_on: "landlord" })).title).toBe("Waiting for the landlord");
    expect(nextActionCopy(base("admin", { waiting_on: "worker" })).title).toBe("Waiting for the worker");
  });

  it("notes an active emergency", () => {
    expect(nextActionCopy(base("admin", { work_stage: "scheduled", waiting_on: "worker", is_emergency: true })).detail).toMatch(
      /Emergency/,
    );
  });

  it("superseded copy", () => {
    expect(nextActionCopy(base("admin"), { superseded: true })).toMatchObject({ tone: "warn" });
  });
});

describe("stage labels", () => {
  it("tenant stepper labels follow plan §7", () => {
    expect(TENANT_STEPS).toEqual(["Reported", "Reviewing", "Scheduled", "In progress", "Completed", "Your check"]);
    const labels = (["submitted", "reviewing", "scheduled", "in_progress", "work_completed"] as WorkStage[]).map((s) =>
      stageLabel(s, "tenant"),
    );
    expect(labels).toEqual(["Reported", "Reviewing", "Scheduled", "In progress", "Completed"]);
    expect(stageLabel("authorized", "tenant")).toBe("Reviewing");
  });

  it("every role has a label for every stage", () => {
    for (const role of VIEWER_ROLES) for (const stage of WORK_STAGES) expect(stageLabel(stage, role)).toBeTruthy();
    expect(stageLabel("authorized", "worker")).toBe("Assigned");
    expect(stageLabel("authorized", "landlord")).toBe("Approved");
  });

  it("tenantStepper marks done / current / upcoming", () => {
    const states = (stage: WorkStage) => tenantStepper(stage).steps.map((s) => s.state);
    expect(states("submitted")).toEqual(["current", "upcoming", "upcoming", "upcoming", "upcoming", "upcoming"]);
    expect(states("authorized")).toEqual(["done", "current", "upcoming", "upcoming", "upcoming", "upcoming"]);
    expect(states("on_hold")).toEqual(["done", "done", "done", "current", "upcoming", "upcoming"]);
    expect(tenantStepper("on_hold").paused).toBe(true);
    expect(states("work_completed")).toEqual(["done", "done", "done", "done", "done", "current"]);
    expect(states("closed")).toEqual(["done", "done", "done", "done", "done", "done"]);
    expect(tenantStepper("cancelled")).toMatchObject({ cancelled: true });
    expect(states("cancelled").every((s) => s === "upcoming")).toBe(true);
  });
});
