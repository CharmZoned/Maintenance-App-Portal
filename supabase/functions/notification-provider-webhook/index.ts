/**
 * Provider webhooks (Resend). Signature-verified and idempotent.
 * Does not enable live sending; it only records delivery/bounce state.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { verifySvixSignature } from "../_shared/notifications/auth.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, svix-id, svix-timestamp, svix-signature",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") {
    return json({ error: "method_not_allowed" }, 405);
  }

  const secret = Deno.env.get("RESEND_WEBHOOK_SECRET") ?? "";
  if (!secret) {
    return json({ error: "webhook_unconfigured" }, 503);
  }

  const body = await req.text();
  const ok = await verifySvixSignature({
    secret,
    body,
    id: req.headers.get("svix-id") ?? "",
    timestamp: req.headers.get("svix-timestamp") ?? "",
    signatureHeader: req.headers.get("svix-signature") ?? "",
  });
  if (!ok) return json({ error: "invalid_signature" }, 400);

  let event: { type?: string; data?: Record<string, unknown> };
  try {
    event = JSON.parse(body) as { type?: string; data?: Record<string, unknown> };
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) return json({ error: "server_misconfigured" }, 503);

  const supabase = createClient(url, serviceKey, { auth: { persistSession: false } });
  const providerId = typeof event.data?.email_id === "string"
    ? event.data.email_id
    : typeof event.data?.id === "string"
    ? event.data.id
    : null;
  const { error } = await supabase.rpc("notification_record_provider_event", {
    p_provider: "resend",
    p_provider_id: providerId,
    p_type: event.type ?? "unknown",
    p_payload: {
      type: event.type,
      email_id: providerId,
    },
  });
  if (error && /does not exist|schema cache/i.test(error.message)) {
    return json({ ok: true, queued: false, reason: "rpc_pending" }, 202);
  }
  if (error) return json({ error: error.message }, 500);
  return json({ ok: true }, 200);
});

function json(body: unknown, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}
