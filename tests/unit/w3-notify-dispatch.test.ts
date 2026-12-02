/**
 * The dark email dispatcher's pure parts (supabase/functions/notification-dispatch/dispatch.ts;
 * contract §2.4). The database side (claim with SKIP LOCKED, finish) is in
 * tests/requirements/w3-notify.test.ts.
 */
import { describe, expect, it } from "vitest";
import {
  type ClaimedDelivery,
  dispatchBatch,
  errorText,
  MAX_ATTEMPTS,
  type Outcome,
  outcomeFor,
  planDelivery,
  RESEND_URL,
} from "../../supabase/functions/notification-dispatch/dispatch";

const row = (partial: Partial<ClaimedDelivery> = {}): ClaimedDelivery => ({
  delivery_id: 1,
  recipient_id: 10,
  to_email: "tina@test.local",
  title: "Visit booked",
  body: "A visit is booked for your request “Tap”.",
  href: "/maintenance/7",
  idempotency_key: "email:10",
  attempts: 1,
  ...partial,
});

describe("planDelivery", () => {
  it("skips everything while RESEND_API_KEY is unset or blank (dark launch)", () => {
    expect(planDelivery(row(), {})).toEqual({ action: "skip", reason: "email_disabled" });
    expect(planDelivery(row(), { apiKey: "  ", from: "x@y.z" })).toEqual({ action: "skip", reason: "email_disabled" });
  });

  it("skips without a sender or a usable address", () => {
    expect(planDelivery(row(), { apiKey: "re_test" })).toEqual({ action: "skip", reason: "no_sender" });
    expect(planDelivery(row({ to_email: null }), { apiKey: "re_test", from: "LG <n@lg.test>" })).toEqual({ action: "skip", reason: "no_address" });
    expect(planDelivery(row({ to_email: "not-an-email" }), { apiKey: "re_test", from: "LG <n@lg.test>" })).toMatchObject({ action: "skip" });
  });

  it("builds one Resend request with the row's idempotency key and a portal link", () => {
    const plan = planDelivery(row(), { apiKey: "re_test", from: "LG <n@lg.test>", portalBaseUrl: "https://portal.example" });
    expect(plan.action).toBe("send");
    if (plan.action !== "send") return;
    expect(plan.request.url).toBe(RESEND_URL);
    expect(plan.request.init.headers["Idempotency-Key"]).toBe("email:10");
    expect(plan.request.init.headers.Authorization).toBe("Bearer re_test");
    const body = JSON.parse(plan.request.init.body);
    expect(body).toMatchObject({ from: "LG <n@lg.test>", to: ["tina@test.local"], subject: "Visit booked" });
    expect(body.text).toContain("https://portal.example/maintenance/7");
  });
});

describe("outcomeFor", () => {
  it("2xx sent, 4xx failed, 429 / 5xx / network retry until the last attempt", () => {
    expect(outcomeFor({ status: 200 }, 1)).toBe("sent");
    expect(outcomeFor({ status: 422 }, 1)).toBe("failed");
    expect(outcomeFor({ status: 429 }, 1)).toBe("retry");
    expect(outcomeFor({ status: 503 }, 2)).toBe("retry");
    expect(outcomeFor(null, 3)).toBe("retry");
    expect(outcomeFor({ status: 503 }, MAX_ATTEMPTS)).toBe("failed");
  });

  it("never writes a key into last_error", () => {
    expect(errorText(new Error("401 Bearer re_abc123 rejected"))).toBe("401 Bearer *** rejected");
    expect(errorText("x".repeat(500))).toHaveLength(200);
  });
});

describe("dispatchBatch", () => {
  function harness(rows: ClaimedDelivery[], send: (n: number) => { status: number } | Error) {
    const finished: Array<[number, Outcome, string | null]> = [];
    let sends = 0;
    return {
      finished,
      sends: () => sends,
      deps: {
        claim: async () => rows,
        finish: async (id: number, outcome: Outcome, _p: string | null, error: string | null) => {
          finished.push([id, outcome, error]);
        },
        send: async () => {
          sends += 1;
          const r = send(sends);
          if (r instanceof Error) throw r;
          return { status: r.status, id: r.status < 300 ? `msg_${sends}` : null, error: null };
        },
      },
    };
  }

  it("without a key: every claimed row is skipped and nothing is sent", async () => {
    const h = harness([row({ delivery_id: 1 }), row({ delivery_id: 2 })], () => ({ status: 200 }));
    const summary = await dispatchBatch(h.deps, { apiKey: undefined, from: "LG <n@lg.test>" });
    expect(summary).toEqual({ claimed: 2, sent: 0, skipped: 2, failed: 0, retry: 0 });
    expect(h.sends()).toBe(0);
    expect(h.finished).toEqual([[1, "skipped", "email_disabled"], [2, "skipped", "email_disabled"]]);
  });

  it("with a key: sends, and records sent / retry / failed per row", async () => {
    const h = harness(
      [row({ delivery_id: 1 }), row({ delivery_id: 2 }), row({ delivery_id: 3 }), row({ delivery_id: 4, to_email: null })],
      (n) => (n === 1 ? { status: 200 } : n === 2 ? new Error("network down") : { status: 400 }),
    );
    const summary = await dispatchBatch(h.deps, { apiKey: "re_test", from: "LG <n@lg.test>" });
    expect(summary).toEqual({ claimed: 4, sent: 1, skipped: 1, failed: 1, retry: 1 });
    expect(h.finished.map(([id, outcome]) => [id, outcome])).toEqual([[1, "sent"], [2, "retry"], [3, "failed"], [4, "skipped"]]);
  });
});
