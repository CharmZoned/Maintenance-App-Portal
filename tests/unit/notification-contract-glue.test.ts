/**
 * Integration glue: frontend RPC names and wake helper match Agent A/C.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { PUSH_RPC } from "@/lib/notification-contract";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

describe("notification RPC contract", () => {
  test("push client uses Agent A RPC names", () => {
    expect(PUSH_RPC).toEqual({
      register: "register_push_subscription",
      revoke: "revoke_push_subscription",
      revokeByEndpoint: "revoke_push_subscription_by_endpoint",
      listDevices: "list_push_devices",
      sendTest: "request_test_notification",
    });
  });

  test("capture fanout calls notification_wake_dispatch", () => {
    const capture = readFileSync(
      resolve(ROOT, "supabase/migrations/20261202170200_notification_capture.sql"),
      "utf8",
    );
    expect(capture).toContain("PERFORM public.notification_wake_dispatch()");
    expect(capture).toMatch(/EXCEPTION\s+WHEN\s+OTHERS THEN/);
    expect(capture).toContain("OLD.status IS DISTINCT FROM NEW.status");
    expect(capture).toMatch(/'update:' \|\| NEW\.id::text \|\| ':' \|\| v_type \|\| ':' \|\| v_event_id::text/);
    expect(capture).toMatch(/'reschedule:' \|\| NEW\.id::text \|\| ':' \|\| v_event_id::text/);
    expect(capture).not.toMatch(/'(update|reschedule):'[^;]*txid_current\(\)/);
  });

  test("delivery controls define notification_wake_dispatch", () => {
    const delivery = readFileSync(
      resolve(ROOT, "supabase/migrations/20261202191000_notification_delivery_controls.sql"),
      "utf8",
    );
    expect(delivery).toContain("create or replace function public.notification_wake_dispatch()");
    expect(delivery).toMatch(/when others then/i);
    expect(delivery).toMatch(/email_live boolean not null default false/i);
    expect(delivery).toMatch(/push_live boolean not null default false/i);
  });

  test("QA Phase 2 glue aliases chat prefs, push RPCs, and dual kill switches", () => {
    const glue = readFileSync(
      resolve(ROOT, "supabase/migrations/20261202192100_notification_qa_phase2_glue.sql"),
      "utf8",
    );
    expect(glue).toContain("chat.office_message");
    expect(glue).toContain("list_my_push_devices");
    expect(glue).toContain("send_test_push_notification");
    expect(glue).toContain("IN ('live', 'allowlist')");
    const capture = readFileSync(
      resolve(ROOT, "supabase/migrations/20261202170200_notification_capture.sql"),
      "utf8",
    );
    expect(capture).toMatch(/preference_event_type := 'office\.message'/);
    expect(capture).toMatch(/preference_event_type := 'request\.message'/);
    expect(capture).toContain("notification_user_ids_request_landlords(p_request)");
  });
});
