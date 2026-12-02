import { isAllowedPushEndpoint } from "./endpoints.ts";
import { classifyHttpStatus, parseRetryAfter, sanitizeError } from "./retry.ts";

export const RESEND_FETCH_TIMEOUT_MS = 15_000;
// The push fetch timeout lives next to the fetch in web-push.ts; re-exported so the
// processor sizes its lease fence from the real value.
export { PUSH_FETCH_TIMEOUT_MS } from "./web-push.ts";
import type { EmailMessage, EmailTransport, PushMessage, PushTransport, TransportResult } from "./types.ts";
import { sendWebPush } from "./web-push.ts";

export function captureEmailTransport(sink: EmailMessage[] = []): EmailTransport {
  return {
    async send(message) {
      sink.push(message);
      return {
        outcome: "accepted",
        providerId: `capture:${message.idempotencyKey}`,
        statusCode: 200,
        retryAfterSeconds: null,
        error: null,
        captured: true,
      };
    },
  };
}

export function capturePushTransport(sink: PushMessage[] = []): PushTransport {
  return {
    async send(message) {
      sink.push(message);
      return {
        outcome: "accepted",
        providerId: `capture:${message.topic}`,
        statusCode: 201,
        retryAfterSeconds: null,
        error: null,
        captured: true,
      };
    },
  };
}

export function resendEmailTransport(opts: {
  apiKey: string;
  from: string;
  fetchImpl?: typeof fetch;
}): EmailTransport {
  const fetchImpl = opts.fetchImpl ?? fetch;
  return {
    async send(message) {
      const response = await fetchImpl("https://api.resend.com/emails", {
        method: "POST",
        signal: AbortSignal.timeout(RESEND_FETCH_TIMEOUT_MS),
        headers: {
          Authorization: `Bearer ${opts.apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": message.idempotencyKey,
        },
        body: JSON.stringify({
          from: opts.from,
          to: [message.to],
          subject: message.subject,
          text: message.text,
          html: message.html,
          tags: Object.entries(message.tags).map(([name, value]) => ({
            name: sanitizeResendTag(name),
            value: sanitizeResendTag(value),
          })),
        }),
      });
      const retryAfter = parseRetryAfter(response.headers.get("retry-after"));
      let providerId: string | null = null;
      let error: string | null = null;
      let providerErrorName: string | null = null;
      try {
        const body = (await response.json()) as { id?: string; message?: string; name?: string };
        providerId = typeof body.id === "string" ? body.id : null;
        providerErrorName = typeof body.name === "string" ? sanitizeError(body.name, 64) : null;
        error = sanitizeError(body.message || body.name || null);
      } catch {
        error = sanitizeError(await response.text().catch(() => response.statusText));
      }
      const classified = classifyHttpStatus(response.status, "email", providerErrorName);
      return {
        ...classified,
        providerId,
        statusCode: response.status,
        retryAfterSeconds: retryAfter,
        error,
        captured: false,
        providerErrorName,
      };
    },
  };
}

export function livePushTransport(opts: {
  vapidPublicKey: string;
  vapidPrivateKey: string;
  vapidSubject: string;
  fetchImpl?: typeof fetch;
}): PushTransport {
  const fetchImpl = opts.fetchImpl ?? fetch;
  return {
    async send(message) {
      if (!isAllowedPushEndpoint(message.endpoint)) {
        return {
          outcome: "permanent_failed",
          providerId: null,
          statusCode: null,
          retryAfterSeconds: null,
          error: "push endpoint rejected",
          captured: false,
          revokeSubscription: true,
        };
      }
      const result = await sendWebPush({
        ...message,
        vapidPublicKey: opts.vapidPublicKey,
        vapidPrivateKey: opts.vapidPrivateKey,
        vapidSubject: opts.vapidSubject,
        fetchImpl,
      });
      return result;
    },
  };
}

export function sanitizeResendTag(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 256);
  return cleaned.length > 0 ? cleaned : "unknown";
}

export function emptyResult(error: string, outcome: TransportResult["outcome"] = "permanent_failed"): TransportResult {
  return {
    outcome,
    providerId: null,
    statusCode: null,
    retryAfterSeconds: null,
    error,
    captured: false,
  };
}
