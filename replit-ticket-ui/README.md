# Replit Ticket UI

Portable Vite + React + TypeScript scaffold for the **Ticket** workflow. Copy this folder into a Replit project and point it at the same Supabase project as the maintenance portal (staging first).

This is **not** the Vite portal under `src/`. Business rules, money visibility, stage transitions, and audience checks live in Supabase **SECURITY DEFINER** RPCs — not in this client.

## Contract

See [`../docs/plans/replit-ticket-ui-contract.md`](../docs/plans/replit-ticket-ui-contract.md) (RPC surface, env vars, copy rules). Parent signatures: [`../docs/plans/maintenance-workflow-v2-rpc-contract.md`](../docs/plans/maintenance-workflow-v2-rpc-contract.md).

## Copy into Replit

1. Copy the entire `replit-ticket-ui/` directory into a new Replit (or paste files).
2. In Replit Secrets / `.env`, set:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
   - Optional: `VITE_APP_ENV=staging` (never production until soak)
3. Install and run:

```bash
npm install
npm run dev
```

Useful scripts: `npm run build`, `npm run typecheck`.

## Auth & roles

Sign in with Supabase Auth email/password. Role / link ids come from JWT claims (`custom_access_token_hook` / `user_roles`). The shell shows a role-filtered screen list; screens are callable stubs that invoke RPCs and print JSON.

## Feature flag

Mutations require `Settings.maintenance_workflow_v2_enabled = true`.

- `src/lib/feature-flag.ts` reads that Settings row (or treats `FEATURE_OFF` from a failed mutation).
- When the flag is off, hide or disable Ticket workflow actions — do **not** invent client-side stage changes.
- Read RPC `get_request_workflow` still works for existing v2 rows.

## Client helpers

| Module | Role |
|--------|------|
| `src/lib/supabase.ts` | `createClient` from Vite env |
| `src/lib/ticket-api.ts` | Typed RPC wrappers; every mutation sends `expectedVersion` + `idempotencyKey` (`crypto.randomUUID`) |
| `src/lib/feature-flag.ts` | `isV2Enabled()` / `isFeatureOffError()` |

Screens (create → triage → tech quote → admin review → landlord package → landlord decide → schedule → execute → verify/close + chat) are functional stubs, not empty placeholders.

## Rules for continuing in Replit

- UI noun is **Ticket**.
- Never show money amounts to tenants.
- Landlord sees landlord price only after the admin package is sent.
- Admin sets margin (`markup_bps`) on the landlord package.
- Non-admins never set ticket priority (no priority field on create).
- After a successful mutation, refetch `getRequestWorkflow`.
