/**
 * Notification dispatcher. Authenticated with NOTIFICATION_WORKER_SECRET.
 * Possession of the public anon key is not enough. Live email/push stay off
 * unless both the env mode and the database channel flags are explicitly live.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { workerAuthorized } from "../_shared/notifications/auth.ts";
import { envOf } from "../_shared/notifications/config.ts";
import { processDispatch } from "../_shared/notifications/processor.ts";
import { supabaseQueue } from "../_shared/notifications/supabase-queue.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-notification-worker-secret",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") {
    return json({ error: "method_not_allowed" }, 405);
  }

  const config = envOf(denoEnv());
  if (!workerAuthorized(req, config.workerSecret)) {
    return json({ error: "unauthorized" }, 401);
  }

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) {
    return json({ error: "server_misconfigured" }, 503);
  }

  const supabase = createClient(url, serviceKey, { auth: { persistSession: false } });
  const queue = supabaseQueue(
    {
      rpc: async (fn, args) => {
        const { data, error } = await supabase.rpc(fn, args);
        return { data, error };
      },
    },
    config.workerId,
  );

  const summary = await processDispatch({ queue, config });
  // A malformed claimed row is a failed run even when its valid siblings were sent.
  const status = summary.queueUnavailable ? 503 : summary.invalidClaimRows > 0 ? 500 : 200;
  return json({
    ok: status === 200,
    claimed: summary.claimed,
    accepted: summary.accepted,
    captured: summary.captured,
    suppressed: summary.suppressed,
    retryable: summary.retryable,
    permanentFailed: summary.permanentFailed,
    quarantined: summary.quarantined,
    deadLettered: summary.deadLettered,
    invalidClaimRows: summary.invalidClaimRows,
    elapsedMs: summary.elapsedMs,
    error: summary.error,
  }, status);
});

function json(body: unknown, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

function denoEnv(): Record<string, string | undefined> {
  const names = [
    "NOTIFICATION_WORKER_ID",
    "NOTIFICATION_WORKER_SECRET",
    "NOTIFICATION_BATCH_LIMIT",
    "NOTIFICATION_LEASE_SECONDS",
    "NOTIFICATION_MAX_ATTEMPTS",
    "NOTIFICATION_IDEMPOTENCY_TTL_MS",
    "NOTIFICATION_MESSAGE_EMAIL_DELAY_MS",
    "NOTIFICATION_PORTAL_ORIGIN",
    "PORTAL_ORIGIN",
    "NOTIFICATION_EMAIL_MODE",
    "NOTIFICATION_PUSH_MODE",
    "NOTIFICATION_EMAIL_ALLOWLIST",
    "NOTIFICATION_PUSH_ALLOWLIST",
    "RESEND_API_KEY",
    "RESEND_FROM_EMAIL",
    "VAPID_PUBLIC_KEY",
    "VAPID_PRIVATE_KEY",
    "VAPID_SUBJECT",
  ];
  const out: Record<string, string | undefined> = {};
  for (const name of names) out[name] = Deno.env.get(name);
  return out;
}
