/**
 * WS-6: notification email dispatcher — DARK LAUNCH (contract §2.4, decision #26).
 *
 * NOT deployed and NOT declared in supabase/config.toml (that file forbids [functions.*]
 * blocks: a declared function ships to production). Email is a paid service that has not
 * been approved, so:
 *   - without RESEND_API_KEY every claimed delivery is marked `skipped` (nothing is sent);
 *   - with it (and NOTIFICATION_FROM_EMAIL), each delivery is sent through Resend with the
 *     row's idempotency key, then recorded sent / failed / retry.
 *
 * Rows are claimed by public.notification_claim_deliveries (FOR UPDATE SKIP LOCKED, leased
 * for 5 minutes) and recorded by public.notification_finish_delivery; both are service_role
 * only. Call it with POST (e.g. from a scheduler) and the service-role key; it answers with a
 * summary { claimed, sent, skipped, failed, retry }.
 *
 * The decisions are in ./dispatch.ts (pure, unit tested in tests/unit/notification-dispatch.test.ts).
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { type ClaimedDelivery, dispatchBatch, type Outcome, type SendRequest } from "./dispatch.ts";

Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) {
    return new Response(JSON.stringify({ error: "not configured" }), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    });
  }
  // Only a caller holding the service-role key may drain the outbox.
  if (req.headers.get("authorization") !== `Bearer ${serviceKey}`) {
    return new Response(JSON.stringify({ error: "forbidden" }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    });
  }

  const supabase = createClient(url, serviceKey, { auth: { persistSession: false } });

  const summary = await dispatchBatch(
    {
      async claim(limit: number): Promise<ClaimedDelivery[]> {
        const { data, error } = await supabase.rpc("notification_claim_deliveries", {
          p_limit: limit,
          p_lease_seconds: 300,
        });
        if (error) throw new Error(error.message);
        return (data ?? []) as ClaimedDelivery[];
      },
      async finish(id: number, outcome: Outcome, providerId: string | null, err: string | null): Promise<void> {
        const { error } = await supabase.rpc("notification_finish_delivery", {
          p_id: id,
          p_outcome: outcome,
          p_provider_message_id: providerId,
          p_error: err,
        });
        if (error) console.error("notification_finish_delivery", id, error.message);
      },
      async send(request: SendRequest) {
        const res = await fetch(request.url, request.init);
        let id: string | null = null;
        let message: string | null = null;
        try {
          const json = (await res.json()) as { id?: string; message?: string };
          id = typeof json.id === "string" ? json.id : null;
          message = typeof json.message === "string" ? json.message : null;
        } catch {
          // No JSON body: keep the status only.
        }
        return { status: res.status, id, error: message };
      },
    },
    {
      apiKey: Deno.env.get("RESEND_API_KEY"),
      from: Deno.env.get("NOTIFICATION_FROM_EMAIL"),
      portalBaseUrl: Deno.env.get("PORTAL_BASE_URL"),
    },
  );

  return new Response(JSON.stringify(summary), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
});
