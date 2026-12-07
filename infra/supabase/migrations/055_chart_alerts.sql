-- Chart alerts move from the browser's localStorage to the account, so a server can evaluate
-- them and send email while no chart is open (docs/plans/email-alerts.md, workstream A).
--
-- Three tables:
--   chart_alerts                one row per alert; the browser owns the definition, the
--                               database owns the trigger state
--   chart_alert_events          the alert log; one row per trigger, whoever saw it first
--   chart_alert_email_outbox    one row per email to send; server only
--
-- Triggers are recorded only through claim_chart_alert_trigger(), which applies the `once`
-- rule and the 60 s `every-time` throttle in one statement. The browser and the alerts
-- service both call it, so one trigger is one event row and at most one email.
--
-- Additive only: no release before this one reads these tables.

begin;

create extension if not exists pgcrypto;

create table if not exists public.chart_alerts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  -- The browser's alert id (`alert:<base36 time>-<random>`), kept so local ids survive import.
  client_id text not null,
  -- ChartAlertDraftV1 (features/chart/lib/chart-alerts.ts), validated by the app.
  definition jsonb not null,
  -- The browser's IANA zone; weekly schedules are local minutes in this zone.
  time_zone text not null,
  paused boolean not null default false,
  -- The browser's updatedAt. A write older than the stored one is refused (PT409), so a stale
  -- tab cannot overwrite a newer edit or bring back a deleted alert.
  client_updated_at timestamptz not null,
  -- Trigger state. Owners cannot write these columns; claim_chart_alert_trigger() and the
  -- reset in chart_alerts_before_write() do.
  trigger_count bigint not null default 0,
  last_triggered_at timestamptz,
  -- Set by the unsubscribe link (service role only). Not a flag in `definition`: sync is
  -- last-write-wins, and a stale tab would switch email back on.
  email_unsubscribed_at timestamptz,
  email_enabled boolean generated always as (
    coalesce((definition #>> '{notifications,email}') = 'true', false)
  ) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint chart_alerts_client_id_length check (char_length(client_id) between 1 and 160),
  constraint chart_alerts_definition_object check (jsonb_typeof(definition) = 'object'),
  constraint chart_alerts_definition_size check (octet_length(definition::text) <= 65536),
  constraint chart_alerts_definition_symbol
    check (jsonb_typeof(definition -> 'symbol') = 'string'),
  constraint chart_alerts_definition_interval
    check (jsonb_typeof(definition -> 'interval') = 'string'),
  constraint chart_alerts_definition_trigger
    check ((definition ->> 'trigger') in ('once', 'every-time')),
  constraint chart_alerts_time_zone_length check (char_length(time_zone) between 1 and 64),
  constraint chart_alerts_trigger_count_non_negative check (trigger_count >= 0)
);

-- Not partial: PostgREST's upsert sends no WHERE with ON CONFLICT (see migration 012).
create unique index if not exists chart_alerts_user_client_id_idx
  on public.chart_alerts (user_id, client_id);

create index if not exists chart_alerts_user_live_idx
  on public.chart_alerts (user_id, client_updated_at desc)
  where deleted_at is null;

-- The alerts service reads only live, unpaused alerts with email on.
create index if not exists chart_alerts_email_live_idx
  on public.chart_alerts (user_id)
  where deleted_at is null and not paused and email_enabled;

create table if not exists public.chart_alert_events (
  id uuid primary key default gen_random_uuid(),
  alert_id uuid not null references public.chart_alerts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  triggered_at timestamptz not null default now(),
  source text not null,
  alert_name text not null,
  symbol text not null,
  condition_summary text not null,
  message text not null,
  constraint chart_alert_events_source check (source in ('browser', 'server')),
  constraint chart_alert_events_alert_name_length check (char_length(alert_name) <= 240),
  constraint chart_alert_events_symbol_length check (char_length(symbol) <= 64),
  constraint chart_alert_events_condition_summary_length
    check (char_length(condition_summary) <= 4000),
  constraint chart_alert_events_message_length check (char_length(message) <= 10000)
);

create index if not exists chart_alert_events_user_triggered_idx
  on public.chart_alert_events (user_id, triggered_at desc);

create index if not exists chart_alert_events_alert_idx
  on public.chart_alert_events (alert_id);

-- No foreign key to chart_alert_events: clearing the log must not cancel an email that is
-- still pending. The row keeps what the sender needs to render it.
create table if not exists public.chart_alert_email_outbox (
  event_id uuid primary key,
  alert_id uuid not null references public.chart_alerts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  triggered_at timestamptz not null,
  alert_name text not null,
  symbol text not null,
  interval text not null,
  condition_summary text not null,
  message text not null,
  status text not null default 'pending',
  skip_reason text,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  -- Rendered once, before the first send, and reused by every retry: Resend replays an
  -- idempotency key only for an identical request.
  subject text,
  text_body text,
  html_body text,
  provider_message_id text,
  last_error text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint chart_alert_email_outbox_status
    check (status in ('pending', 'sent', 'failed', 'capped', 'skipped')),
  constraint chart_alert_email_outbox_attempts_non_negative check (attempts >= 0),
  constraint chart_alert_email_outbox_last_error_length
    check (last_error is null or char_length(last_error) <= 2000)
);

create index if not exists chart_alert_email_outbox_pending_idx
  on public.chart_alert_email_outbox (next_attempt_at)
  where status = 'pending';

-- The sender's hourly and daily caps count a user's recent rows.
create index if not exists chart_alert_email_outbox_user_created_idx
  on public.chart_alert_email_outbox (user_id, created_at desc);

create or replace function public.chart_alerts_before_write()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  -- An unknown zone name raises here.
  perform now() at time zone new.time_zone;

  if tg_op = 'INSERT' then
    -- PostgREST upserts fire this before the conflict is found; an existing alert is an
    -- update, not a new one, and does not count against the limit.
    if new.deleted_at is null and not exists (
      select 1 from public.chart_alerts
      where user_id = new.user_id and client_id = new.client_id
    ) then
      perform pg_advisory_xact_lock(hashtextextended('chart_alerts:' || new.user_id::text, 0));
      if (
        select count(*) from public.chart_alerts
        where user_id = new.user_id and deleted_at is null
      ) >= 100 then
        raise sqlstate 'PT409' using message = 'A maximum of 100 chart alerts can be saved.';
      end if;
    end if;
    new.trigger_count := 0;
    new.last_triggered_at := null;
    new.email_unsubscribed_at := null;
    new.created_at := now();
    new.updated_at := now();
    return new;
  end if;

  if new.client_updated_at < old.client_updated_at then
    raise sqlstate 'PT409' using
      message = 'This chart alert was changed elsewhere.',
      detail = 'Reload the alert before saving it again.';
  end if;

  if new.deleted_at is null and old.deleted_at is not null then
    perform pg_advisory_xact_lock(hashtextextended('chart_alerts:' || new.user_id::text, 0));
    if (
      select count(*) from public.chart_alerts
      where user_id = new.user_id and deleted_at is null
    ) >= 100 then
      raise sqlstate 'PT409' using message = 'A maximum of 100 chart alerts can be saved.';
    end if;
  end if;

  -- The same rule as haveEvaluationSettingsChanged in use-chart-alerts.ts: an edit that changes
  -- what or when the alert evaluates starts it over.
  if (old.definition -> 'symbol') is distinct from (new.definition -> 'symbol')
    or (old.definition -> 'interval') is distinct from (new.definition -> 'interval')
    or (old.definition -> 'trigger') is distinct from (new.definition -> 'trigger')
    or (old.definition -> 'expiration') is distinct from (new.definition -> 'expiration')
    or (old.definition -> 'expiresAt') is distinct from (new.definition -> 'expiresAt')
    or (old.definition -> 'conditions') is distinct from (new.definition -> 'conditions')
    or (old.definition -> 'schedule') is distinct from (new.definition -> 'schedule')
  then
    new.trigger_count := 0;
    new.last_triggered_at := null;
  end if;

  -- Switching email on again in the dialog undoes an earlier unsubscribe.
  if coalesce((old.definition #>> '{notifications,email}') = 'true', false) = false
    and coalesce((new.definition #>> '{notifications,email}') = 'true', false)
  then
    new.email_unsubscribed_at := null;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists chart_alerts_before_write on public.chart_alerts;
create trigger chart_alerts_before_write
before insert or update on public.chart_alerts
for each row execute function public.chart_alerts_before_write();

-- Records one trigger of one alert if the alert may trigger now, and returns the event id;
-- returns null when it may not (paused, deleted, a `once` alert that already fired, an
-- `every-time` alert inside its 60 s throttle, or another caller won). Expiry and the weekly
-- schedule are the caller's checks.
--
-- A signed-in caller (the browser) may claim only its own alerts and is recorded as
-- `browser`. Execution is granted to `authenticated` and `service_role` only, so a caller with
-- no user id is the alerts service or the service role, recorded as `server`.
create or replace function public.claim_chart_alert_trigger(
  p_alert_id uuid,
  p_alert_name text,
  p_condition_summary text,
  p_message text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  caller_id uuid := auth.uid();
  claimed public.chart_alerts%rowtype;
  event_id uuid;
  event_source text := case when caller_id is null then 'server' else 'browser' end;
  claimed_at timestamptz := clock_timestamp();
begin
  update public.chart_alerts as alert
  set trigger_count = alert.trigger_count + 1,
      last_triggered_at = claimed_at
  where alert.id = p_alert_id
    and (caller_id is null or alert.user_id = caller_id)
    and alert.deleted_at is null
    and not alert.paused
    and (
      (alert.definition ->> 'trigger' = 'once' and alert.trigger_count = 0)
      or (
        alert.definition ->> 'trigger' = 'every-time'
        and (
          alert.last_triggered_at is null
          or alert.last_triggered_at <= claimed_at - interval '60 seconds'
        )
      )
    )
  returning alert.* into claimed;

  if not found then
    return null;
  end if;

  insert into public.chart_alert_events (
    alert_id, user_id, triggered_at, source, alert_name, symbol, condition_summary, message
  )
  values (
    claimed.id,
    claimed.user_id,
    claimed_at,
    event_source,
    left(coalesce(p_alert_name, ''), 240),
    left(claimed.definition ->> 'symbol', 64),
    left(coalesce(p_condition_summary, ''), 4000),
    left(coalesce(p_message, ''), 10000)
  )
  returning id into event_id;

  if claimed.email_enabled and claimed.email_unsubscribed_at is null then
    insert into public.chart_alert_email_outbox (
      event_id, alert_id, user_id, triggered_at, alert_name, symbol, interval,
      condition_summary, message
    )
    values (
      event_id,
      claimed.id,
      claimed.user_id,
      claimed_at,
      left(coalesce(p_alert_name, ''), 240),
      left(claimed.definition ->> 'symbol', 64),
      left(claimed.definition ->> 'interval', 32),
      left(coalesce(p_condition_summary, ''), 4000),
      left(coalesce(p_message, ''), 10000)
    );
  end if;

  -- The log keeps a user's newest 500 entries, as the browser log did.
  delete from public.chart_alert_events as old_event
  where old_event.user_id = claimed.user_id
    and old_event.id in (
      select kept.id from public.chart_alert_events as kept
      where kept.user_id = claimed.user_id
      order by kept.triggered_at desc, kept.id desc
      offset 500
    );

  return event_id;
end;
$$;

alter table public.chart_alerts enable row level security;
alter table public.chart_alert_events enable row level security;
alter table public.chart_alert_email_outbox enable row level security;

-- Supabase grants every table to anon, authenticated and service_role by default.
revoke all on table public.chart_alerts, public.chart_alert_events,
  public.chart_alert_email_outbox from public, anon, authenticated, service_role;

-- Owners write only the browser's columns. UPDATE includes user_id and client_id because a
-- PostgREST upsert sets every column it sent in DO UPDATE; RLS keeps user_id the caller's.
grant select on table public.chart_alerts to authenticated;
grant insert (user_id, client_id, definition, time_zone, paused, client_updated_at, deleted_at)
  on table public.chart_alerts to authenticated;
grant update (user_id, client_id, definition, time_zone, paused, client_updated_at, deleted_at)
  on table public.chart_alerts to authenticated;
grant select, delete on table public.chart_alert_events to authenticated;

grant select, insert, update, delete on table public.chart_alerts, public.chart_alert_events,
  public.chart_alert_email_outbox to service_role;

revoke all on function public.claim_chart_alert_trigger(uuid, text, text, text) from public, anon;
grant execute on function public.claim_chart_alert_trigger(uuid, text, text, text)
  to authenticated, service_role;

drop policy if exists chart_alerts_select_own on public.chart_alerts;
create policy chart_alerts_select_own on public.chart_alerts
for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists chart_alerts_insert_own on public.chart_alerts;
create policy chart_alerts_insert_own on public.chart_alerts
for insert to authenticated with check ((select auth.uid()) = user_id);

drop policy if exists chart_alerts_update_own on public.chart_alerts;
create policy chart_alerts_update_own on public.chart_alerts
for update to authenticated using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

drop policy if exists chart_alert_events_select_own on public.chart_alert_events;
create policy chart_alert_events_select_own on public.chart_alert_events
for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists chart_alert_events_delete_own on public.chart_alert_events;
create policy chart_alert_events_delete_own on public.chart_alert_events
for delete to authenticated using ((select auth.uid()) = user_id);

commit;

notify pgrst, 'reload schema';
