-- Agent C (delivery): independent email/push kill switches, dispatch run
-- metrics, and a hosted wake/cron helper. Event capture, claim RPCs, and
-- recipient authorization remain Agent A's. Live sending defaults OFF.
--
-- Emulator-safe: pg_cron / pg_net / vault are used only when present.

create table private.notification_delivery_controls (
  id boolean primary key default true check (id),
  email_live boolean not null default false,
  push_live boolean not null default false,
  email_allowlist text[] not null default '{}',
  push_allowlist_user_ids uuid[] not null default '{}',
  updated_at timestamptz not null default now(),
  updated_note text
);

comment on table private.notification_delivery_controls is
  'Singleton kill switches for notification email/push. Both flags default false so development never opens live customer sends.';

alter table private.notification_delivery_controls enable row level security;

insert into private.notification_delivery_controls (id, email_live, push_live)
values (true, false, false)
on conflict (id) do nothing;

create table private.notification_dispatch_runs (
  id uuid primary key default gen_random_uuid(),
  started_at timestamptz not null,
  finished_at timestamptz not null default now(),
  worker_id text not null check (char_length(worker_id) between 1 and 80),
  claimed integer not null default 0 check (claimed >= 0),
  accepted integer not null default 0 check (accepted >= 0),
  captured integer not null default 0 check (captured >= 0),
  suppressed integer not null default 0 check (suppressed >= 0),
  retryable integer not null default 0 check (retryable >= 0),
  permanent_failed integer not null default 0 check (permanent_failed >= 0),
  quarantined integer not null default 0 check (quarantined >= 0),
  dead_lettered integer not null default 0 check (dead_lettered >= 0),
  elapsed_ms integer not null default 0 check (elapsed_ms >= 0),
  error text check (error is null or char_length(error) <= 200)
);

comment on table private.notification_dispatch_runs is
  'Redacted per-run counters from dispatch-notifications. No recipient payloads.';

alter table private.notification_dispatch_runs enable row level security;

create index notification_dispatch_runs_finished_idx
  on private.notification_dispatch_runs (finished_at desc);

create or replace function public.notification_get_delivery_controls()
returns jsonb
language sql
stable
security definer
set search_path to ''
as $$
  select coalesce(
    (
      select jsonb_build_object(
        'email_live', c.email_live,
        'push_live', c.push_live,
        'email_allowlist', to_jsonb(c.email_allowlist),
        'push_allowlist_user_ids', to_jsonb(c.push_allowlist_user_ids)
      )
      from private.notification_delivery_controls c
      where c.id
    ),
    jsonb_build_object(
      'email_live', false,
      'push_live', false,
      'email_allowlist', '[]'::jsonb,
      'push_allowlist_user_ids', '[]'::jsonb
    )
  )
$$;

comment on function public.notification_get_delivery_controls() is
  'Service-role: current email/push kill switches and canary allowlists.';

create or replace function public.notification_record_dispatch_run(
  p_started_at timestamptz,
  p_finished_at timestamptz,
  p_worker_id text,
  p_claimed integer,
  p_accepted integer,
  p_captured integer,
  p_suppressed integer,
  p_retryable integer,
  p_permanent_failed integer,
  p_quarantined integer,
  p_dead_lettered integer,
  p_elapsed_ms integer,
  p_error text
)
returns uuid
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_id uuid;
begin
  insert into private.notification_dispatch_runs (
    started_at, finished_at, worker_id, claimed, accepted, captured,
    suppressed, retryable, permanent_failed, quarantined, dead_lettered,
    elapsed_ms, error
  ) values (
    p_started_at, p_finished_at, left(coalesce(p_worker_id, 'unknown'), 80),
    greatest(coalesce(p_claimed, 0), 0),
    greatest(coalesce(p_accepted, 0), 0),
    greatest(coalesce(p_captured, 0), 0),
    greatest(coalesce(p_suppressed, 0), 0),
    greatest(coalesce(p_retryable, 0), 0),
    greatest(coalesce(p_permanent_failed, 0), 0),
    greatest(coalesce(p_quarantined, 0), 0),
    greatest(coalesce(p_dead_lettered, 0), 0),
    greatest(coalesce(p_elapsed_ms, 0), 0),
    case when p_error is null then null else left(p_error, 200) end
  )
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.notification_delivery_metrics()
returns jsonb
language sql
stable
security definer
set search_path to ''
as $$
  select jsonb_build_object(
    'email_live', c.email_live,
    'push_live', c.push_live,
    'runs_last_hour', (
      select count(*) from private.notification_dispatch_runs r
      where r.finished_at >= now() - interval '1 hour'
    ),
    'captured_last_hour', (
      select coalesce(sum(r.captured), 0) from private.notification_dispatch_runs r
      where r.finished_at >= now() - interval '1 hour'
    ),
    'accepted_last_hour', (
      select coalesce(sum(r.accepted), 0) from private.notification_dispatch_runs r
      where r.finished_at >= now() - interval '1 hour'
    ),
    'retryable_last_hour', (
      select coalesce(sum(r.retryable), 0) from private.notification_dispatch_runs r
      where r.finished_at >= now() - interval '1 hour'
    ),
    'dead_lettered_last_hour', (
      select coalesce(sum(r.dead_lettered), 0) from private.notification_dispatch_runs r
      where r.finished_at >= now() - interval '1 hour'
    ),
    'quarantined_last_hour', (
      select coalesce(sum(r.quarantined), 0) from private.notification_dispatch_runs r
      where r.finished_at >= now() - interval '1 hour'
    ),
    'p95_elapsed_ms_last_hour', (
      select percentile_cont(0.95) within group (order by r.elapsed_ms)
      from private.notification_dispatch_runs r
      where r.finished_at >= now() - interval '1 hour'
    )
  )
  from private.notification_delivery_controls c
  where c.id
$$;

create or replace function public.notification_wake_dispatch()
returns bigint
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_url text;
  v_secret text;
  v_request_id bigint := 0;
begin
  if to_regnamespace('net') is null or to_regprocedure('net.http_post(text, jsonb, jsonb, jsonb, integer)') is null then
    return 0;
  end if;

  if to_regclass('vault.decrypted_secrets') is not null then
    select ds.decrypted_secret into v_url
      from vault.decrypted_secrets ds
     where ds.name = 'notification_functions_url'
     limit 1;
    select ds.decrypted_secret into v_secret
      from vault.decrypted_secrets ds
     where ds.name = 'notification_worker_secret'
     limit 1;
  end if;

  if v_url is null or v_secret is null or v_url = '' or v_secret = '' then
    return 0;
  end if;

  execute
    'select net.http_post($1, $2, $3, $4, $5)'
    into v_request_id
    using
      rtrim(v_url, '/') || '/functions/v1/dispatch-notifications',
      jsonb_build_object('source', 'wake'),
      '{}'::jsonb,
      jsonb_build_object(
        'Content-Type', 'application/json',
        'x-notification-worker-secret', v_secret
      ),
      5000;
  return coalesce(v_request_id, 0);
exception
  when others then
    raise notice 'notification_wake_dispatch failed: %', SQLERRM;
    return 0;
end;
$$;

comment on function public.notification_wake_dispatch() is
  'Service-role/cron: POST dispatch-notifications when Vault secrets are present. No-op in the emulator.';

revoke all on table private.notification_delivery_controls from public, anon, authenticated;
revoke all on table private.notification_dispatch_runs from public, anon, authenticated;
grant select, update on table private.notification_delivery_controls to service_role;
grant select, insert on table private.notification_dispatch_runs to service_role;

revoke all on function public.notification_get_delivery_controls() from public, anon, authenticated;
revoke all on function public.notification_record_dispatch_run(timestamptz, timestamptz, text, integer, integer, integer, integer, integer, integer, integer, integer, integer, text) from public, anon, authenticated;
revoke all on function public.notification_delivery_metrics() from public, anon, authenticated;
revoke all on function public.notification_wake_dispatch() from public, anon, authenticated;

grant execute on function public.notification_get_delivery_controls() to service_role;
grant execute on function public.notification_record_dispatch_run(timestamptz, timestamptz, text, integer, integer, integer, integer, integer, integer, integer, integer, integer, text) to service_role;
grant execute on function public.notification_delivery_metrics() to service_role;
grant execute on function public.notification_wake_dispatch() to service_role;

do $cron$
begin
  begin
    execute 'create extension if not exists pg_cron';
  exception
    when others then
      raise notice 'pg_cron not available: %', sqlerrm;
      return;
  end;

  if to_regprocedure('cron.schedule(text, text, text)') is null then
    return;
  end if;

  perform cron.schedule(
    'dispatch-notifications',
    '30 seconds',
    $job$select public.notification_wake_dispatch();$job$
  );
exception
  when others then
    raise notice 'did not schedule dispatch-notifications: %', sqlerrm;
end
$cron$;
