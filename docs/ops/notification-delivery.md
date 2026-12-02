# Notification delivery (email + Web Push)

Agent C worker for [PR #136](https://github.com/CharmZoned/Maintenance-App-Portal/pull/136). Live customer sends stay **off** until an operator sets both the environment mode and the database kill switch.

This document names secrets; it does not contain values. Do not commit service-role keys or VAPID private keys.

## What this lane owns

- `supabase/functions/dispatch-notifications/`
- `supabase/functions/notification-provider-webhook/`
- `supabase/functions/_shared/notifications/`
- Delivery retry, lease recovery, duplicate identity, capture/allowlist/live adapters
- Independent channel kill switches and dispatch-run metrics
- Cron/wake helper `public.notification_wake_dispatch()` (no-op until Vault secrets exist)

Agent A owns event capture, recipient authorization, claim/ack RPCs, preferences, and push-subscription storage. Agent B owns the service worker, manifest, and device setup UI.

## Environment variables (no values)

Set these on the Supabase Edge Function secrets for the target project. Unset mode variables default to `capture`.

| Name | Required | Purpose |
|---|---|---|
| `NOTIFICATION_WORKER_SECRET` | yes to run | Shared secret for cron/`pg_net`. Header `x-notification-worker-secret` or `Authorization: Bearer`. The public anon key is not accepted. |
| `NOTIFICATION_WORKER_ID` | no | Lease identity. Default `dispatch-notifications`. |
| `NOTIFICATION_EMAIL_MODE` | no | `off` \| `capture` \| `allowlist` \| `live`. Default `capture`. |
| `NOTIFICATION_PUSH_MODE` | no | Same as email, independent. Default `capture`. |
| `NOTIFICATION_EMAIL_ALLOWLIST` | allowlist mode | Comma-separated emails that may receive live mail. |
| `NOTIFICATION_PUSH_ALLOWLIST` | allowlist mode | Comma-separated Auth user UUIDs that may receive live push. |
| `NOTIFICATION_PORTAL_ORIGIN` | https origin | Canonical portal origin for authenticated links. Staging: the stable staging HTTPS origin, not a PR preview URL. |
| `NOTIFICATION_BATCH_LIMIT` | no | Claim batch size. Default `25`. |
| `NOTIFICATION_LEASE_SECONDS` | no | Claim lease. Default `45`; raised to at least 40s. The worker stops starting sends once less than the send timeout (15s) + 10s margin is left. |
| `NOTIFICATION_MAX_ATTEMPTS` | no | Then dead-letter. Default `8`. |
| `NOTIFICATION_MESSAGE_EMAIL_DELAY_MS` | no | Read-watermark delay for message email. Default `2000`. |
| `NOTIFICATION_IDEMPOTENCY_TTL_MS` | no | Quarantine ambiguous email retries before Resend's 24h window. Default 23h. |
| `RESEND_API_KEY` | live email | Resend API key. |
| `RESEND_FROM_EMAIL` | live email | Verified From address. |
| `RESEND_WEBHOOK_SECRET` | webhooks | Svix signing secret (`whsec_…`) for `notification-provider-webhook`. |
| `VAPID_PUBLIC_KEY` | live push | URL-safe base64 uncompressed P-256 public key (browser-safe). |
| `VAPID_PRIVATE_KEY` | live push | URL-safe base64 32-byte private key. Server-only. |
| `VAPID_SUBJECT` | live push | `mailto:` contact for VAPID JWTs. |
| `SUPABASE_URL` | platform | Provided to Edge Functions. |
| `SUPABASE_SERVICE_ROLE_KEY` | platform | Provided to Edge Functions. Never ship to the browser. |

Vault names used by `notification_wake_dispatch()` (hosted only; create in Dashboard, not in git):

| Vault name | Value |
|---|---|
| `notification_functions_url` | `https://<project-ref>.supabase.co` |
| `notification_worker_secret` | same as `NOTIFICATION_WORKER_SECRET` |

## Kill switches (three gates, all default off / capture)

Live customer email or push requires **all three**. Flipping one switch does nothing.

1. **Env** `NOTIFICATION_EMAIL_MODE` / `NOTIFICATION_PUSH_MODE` — unset defaults to `capture`. `live` or `allowlist` is forced back to `capture` unless the matching DB live flag is true.
2. **Agent C table** `private.notification_delivery_controls` (singleton `id = true`): `email_live` / `push_live` default **false**, plus optional allowlists.
3. **Agent A table** `private.notification_channel_config.mode` per channel, default **`off`**. `notification_get_delivery_controls()` reports `email_live`/`push_live` true only when C's flag is true **and** A's mode is `live` or `allowlist`. Recheck suppresses `not_allowlisted` only; `off` and `capture` still enqueue/record without a provider send.

Email and push are independent. `VITE_APP_ENV` is not a send guard. Unset Resend/VAPID keys also force capture.

## Agent A RPC contract

The dispatcher calls these service-role-only RPCs. Until they exist, the worker returns `503` with `queueUnavailable` and still records a dispatch run when `notification_record_dispatch_run` is present.

| RPC | Role |
|---|---|
| `notification_claim_deliveries(p_worker_id, p_limit, p_lease_seconds)` | `FOR UPDATE SKIP LOCKED` claim of due email rows and push targets |
| `notification_recheck_delivery(p_delivery_id, p_target_id, p_recipient_user_id)` | Send-time auth, preference, account, read watermark, current subscription |
| `notification_ack_delivery(...)` | accepted / captured / suppressed / permanent_failed / quarantined / dead_letter |
| `notification_retry_delivery(...)` | Release lease, set `next_attempt_at`, store sanitized error |
| `notification_fence_delivery(p_delivery_id, p_target_id, p_worker_id, p_attempts, p_hold_seconds)` | Called right before each provider send. True only while this worker still holds the claim; extends the lease over the send so no other run can reclaim it and send twice |
| `notification_recover_expired_leases()` | Return expired leases to pending |
| `notification_revoke_push_subscription(p_subscription_id, p_reason)` | 404/410 endpoint retirement |
| `notification_record_provider_event(p_provider, p_provider_id, p_event_id, p_type, p_payload)` | Idempotent Resend webhook. `p_event_id` is the Svix `svix-id`. Missing RPC must surface to the worker so it can return **503** (not 2xx) and let Resend retry. |
| `notification_get_delivery_controls()` | **Shipped here** |
| `notification_record_dispatch_run(...)` | **Shipped here** |

Claim uniqueness: `(event_id, recipient_user_id, channel)` for email; push children unique on `(delivery_id, subscription_id)`. Freeze the provider idempotency key per delivery (`Idempotency-Key` for Resend). A crash after provider acceptance must retry with the same key.

On new due rows (especially messages), Agent A should `select public.notification_wake_dispatch()` in the same transaction so submission is not waiting on the 30s cron. Cron is lease recovery and retries.

## Reliability

- Transient: 429 / 5xx / 408, exponential backoff with jitter, `Retry-After` honored
- Push 404/410: revoke that subscription only; other devices retry independently
- Resend idempotency is 24 hours: after 23 hours, quarantine instead of resending
- Outcomes: accepted (provider took it), captured (local/off), suppressed, retryable, permanent_failed, quarantined, dead_letter
- Provider acceptance is not inbox or lock-screen proof

## Latency target (new message)

Target: submit a new-message notification to the provider (or capture adapter) in **under 5 seconds** under normal conditions, given an immediate wake.

Measured in `tests/unit/notification-delivery-latency.test.ts` on this change:

- Message **email** including the 2s read-watermark delay: captured in under 5s (real `performance.now()`)
- Message **push**: no delay; captured well under 1s

Hosted end-to-end 5s is **not** claimed until staging runs with Agent A's wake-on-insert. The 30s cron alone cannot meet that target.

## Rollback

1. Set `NOTIFICATION_EMAIL_MODE=off` and/or `NOTIFICATION_PUSH_MODE=off`
2. Keep `email_live` / `push_live` false and A's `notification_channel_config.mode` at `off`
3. Do not bulk-replay queued rows; expire/reconcile first

## Local / preview / staging

Seed and emulator paths never send real mail or push. Capture adapters record provider-shaped results without network I/O. Unset Resend/VAPID keys also force capture even if someone sets `live` by mistake and flips the DB flag.
