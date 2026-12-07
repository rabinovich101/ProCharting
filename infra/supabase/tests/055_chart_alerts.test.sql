\set ON_ERROR_STOP on

-- Run with psql -f against a stock PostgreSQL as the superuser, in a database of its own: the
-- migration commits, so the fixture objects it needs (roles, auth.users, auth.uid()) and the
-- tables stay. Every row the assertions write is rolled back.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end;
$$;
alter role service_role bypassrls;
grant usage on schema public to anon, authenticated, service_role;
-- Supabase grants broad table and function privileges by default; the migration must narrow them.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;

create schema if not exists auth;
grant usage on schema auth to anon, authenticated, service_role;
create table if not exists auth.users (
  id uuid primary key,
  email text,
  email_confirmed_at timestamptz
);
-- Supabase's definition.
create or replace function auth.uid() returns uuid language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;
grant execute on function auth.uid() to anon, authenticated, service_role;

\ir ../migrations/055_chart_alerts.sql
-- A second application must be harmless.
\ir ../migrations/055_chart_alerts.sql

begin;

insert into auth.users (id, email, email_confirmed_at) values
  ('10000000-0000-4000-8000-000000000001', 'owner@example.invalid', now()),
  ('10000000-0000-4000-8000-000000000002', 'other@example.invalid', now());

create function pg_temp.definition(
  trigger_kind text,
  email boolean,
  name text default 'Alert',
  threshold numeric default 100
) returns jsonb language sql as $$
  select jsonb_build_object(
    'version', 1,
    'symbol', 'BINANCE:BTCUSDT',
    'exchange', 'Binance',
    'interval', '1m',
    'currency', 'USDT',
    'conditions', jsonb_build_array(jsonb_build_object(
      'kind', 'comparison',
      'source', jsonb_build_object('id', 'price:close', 'label', 'Price', 'kind', 'price'),
      'operator', 'crossing-up',
      'comparator', jsonb_build_object('kind', 'value', 'value', threshold)
    )),
    'trigger', trigger_kind,
    'expiration', 'open-ended',
    'expiresAt', null,
    'schedule', jsonb_build_object('kind', 'always'),
    'notifications', jsonb_build_object(
      'browser', true, 'inApp', true,
      'sound', jsonb_build_object('enabled', false, 'cadence', 'once'),
      'webhookUrl', null, 'email', email, 'alternativeEmail', false
    ),
    'name', name,
    'message', ''
  )
$$;

create function pg_temp.act_as(user_id uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub', user_id::text, true),
         set_config('request.jwt.claims', jsonb_build_object('sub', user_id, 'role', 'authenticated')::text, true);
$$;

create function pg_temp.act_as_server() returns void language sql as $$
  select set_config('request.jwt.claim.sub', '', true),
         set_config('request.jwt.claims', '', true);
$$;

-- Grants and RLS.
do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.chart_alerts'::regclass)
    or not (select relrowsecurity from pg_class where oid = 'public.chart_alert_events'::regclass)
    or not (select relrowsecurity from pg_class where oid = 'public.chart_alert_email_outbox'::regclass)
  then
    raise exception 'Every chart alert table must have RLS enabled';
  end if;
  if has_table_privilege('anon', 'public.chart_alerts', 'SELECT')
    or has_table_privilege('anon', 'public.chart_alert_events', 'SELECT')
    or has_table_privilege('anon', 'public.chart_alert_email_outbox', 'SELECT')
  then
    raise exception 'Signed-out visitors must have no chart alert grant';
  end if;
  if has_table_privilege('authenticated', 'public.chart_alert_email_outbox', 'SELECT')
    or has_table_privilege('authenticated', 'public.chart_alert_email_outbox', 'INSERT')
  then
    raise exception 'Accounts must not read or write the email outbox';
  end if;
  if has_table_privilege('authenticated', 'public.chart_alert_events', 'INSERT')
    or has_table_privilege('authenticated', 'public.chart_alert_events', 'UPDATE')
  then
    raise exception 'Accounts write events only through the claim function';
  end if;
  if has_column_privilege('authenticated', 'public.chart_alerts', 'trigger_count', 'UPDATE')
    or has_column_privilege('authenticated', 'public.chart_alerts', 'last_triggered_at', 'UPDATE')
    or has_column_privilege('authenticated', 'public.chart_alerts', 'email_unsubscribed_at', 'UPDATE')
    or has_column_privilege('authenticated', 'public.chart_alerts', 'trigger_count', 'INSERT')
  then
    raise exception 'Accounts must not write trigger state or the unsubscribe column';
  end if;
  if has_table_privilege('authenticated', 'public.chart_alerts', 'DELETE') then
    raise exception 'Alerts are tombstoned, not deleted, by accounts';
  end if;
  if has_function_privilege('anon', 'public.claim_chart_alert_trigger(uuid, text, text, text)', 'EXECUTE') then
    raise exception 'Signed-out visitors must not claim triggers';
  end if;
  if not has_function_privilege('authenticated', 'public.claim_chart_alert_trigger(uuid, text, text, text)', 'EXECUTE') then
    raise exception 'Accounts must be able to claim triggers';
  end if;
end;
$$;

-- The other account's alert exists before the owner acts.
select pg_temp.act_as('10000000-0000-4000-8000-000000000002');
set local role authenticated;
insert into public.chart_alerts (user_id, client_id, definition, time_zone, client_updated_at)
values ('10000000-0000-4000-8000-000000000002', 'alert:other', pg_temp.definition('every-time', true), 'UTC', now());
reset role;

select pg_temp.act_as('10000000-0000-4000-8000-000000000001');
set local role authenticated;

do $$
declare
  owner_id uuid := '10000000-0000-4000-8000-000000000001';
  other_alert uuid;
  once_alert uuid;
  every_alert uuid;
  quiet_alert uuid;
  event_id uuid;
  denied boolean;
  affected integer;
begin
  -- Owners write their own rows only.
  insert into public.chart_alerts (user_id, client_id, definition, time_zone, client_updated_at)
  values (owner_id, 'alert:once', pg_temp.definition('once', true), 'Asia/Jerusalem', now())
  returning id into once_alert;
  insert into public.chart_alerts (user_id, client_id, definition, time_zone, client_updated_at)
  values (owner_id, 'alert:every', pg_temp.definition('every-time', true), 'UTC', now())
  returning id into every_alert;
  insert into public.chart_alerts (user_id, client_id, definition, time_zone, client_updated_at)
  values (owner_id, 'alert:quiet', pg_temp.definition('every-time', false), 'UTC', now())
  returning id into quiet_alert;

  if (select count(*) from public.chart_alerts) <> 3 then
    raise exception 'An account must see only its own alerts';
  end if;
  if not (select email_enabled from public.chart_alerts where id = once_alert)
    or (select email_enabled from public.chart_alerts where id = quiet_alert)
  then
    raise exception 'email_enabled must follow notifications.email';
  end if;

  denied := false;
  begin
    insert into public.chart_alerts (user_id, client_id, definition, time_zone, client_updated_at)
    values ('10000000-0000-4000-8000-000000000002', 'alert:forged', pg_temp.definition('once', true), 'UTC', now());
  exception when insufficient_privilege then denied := true;
  end;
  if not denied then raise exception 'An account must not insert alerts for another account'; end if;

  denied := false;
  begin
    update public.chart_alerts set trigger_count = 5 where id = once_alert;
  exception when insufficient_privilege then denied := true;
  end;
  if not denied then raise exception 'An account must not write trigger_count'; end if;

  denied := false;
  begin
    insert into public.chart_alerts (user_id, client_id, definition, time_zone, client_updated_at)
    values (owner_id, 'alert:zone', pg_temp.definition('once', true), 'Mars/Olympus', now());
  exception when others then denied := sqlerrm like '%time zone%';
  end;
  if not denied then raise exception 'An unknown time zone must be refused'; end if;

  denied := false;
  begin
    insert into public.chart_alerts (user_id, client_id, definition, time_zone, client_updated_at)
    values (owner_id, 'alert:kind', pg_temp.definition('sometimes', true), 'UTC', now());
  exception when check_violation then denied := true;
  end;
  if not denied then raise exception 'An unknown trigger kind must be refused'; end if;

  -- A stale write is refused with PT409.
  denied := false;
  begin
    update public.chart_alerts
    set definition = pg_temp.definition('once', true, 'Stale'),
        client_updated_at = now() - interval '1 minute'
    where id = once_alert;
  exception when sqlstate 'PT409' then denied := true;
  end;
  if not denied then raise exception 'An older client write must be refused'; end if;

  -- Another account's alert cannot be claimed.
  select id into other_alert from public.chart_alerts where client_id = 'alert:other';
  if other_alert is not null then raise exception 'Another account''s alert must be invisible'; end if;
end;
$$;

reset role;
select set_config('procharting_test.other_alert', id::text, true)
from public.chart_alerts where client_id = 'alert:other';
set local role authenticated;

do $$
begin
  if public.claim_chart_alert_trigger(
    current_setting('procharting_test.other_alert')::uuid, 'x', 'x', 'x'
  ) is not null then
    raise exception 'An account must not claim another account''s alert';
  end if;
end;
$$;

do $$
declare
  once_alert uuid := (select id from public.chart_alerts where client_id = 'alert:once');
  every_alert uuid := (select id from public.chart_alerts where client_id = 'alert:every');
  quiet_alert uuid := (select id from public.chart_alerts where client_id = 'alert:quiet');
  first_event uuid;
begin
  -- `once`: the first claim wins, the second loses.
  first_event := public.claim_chart_alert_trigger(once_alert, 'Once', 'Price Crossing Up 100', 'hello');
  if first_event is null then raise exception 'The first claim of a once alert must win'; end if;
  if public.claim_chart_alert_trigger(once_alert, 'Once', 'Price Crossing Up 100', 'hello') is not null then
    raise exception 'A once alert must trigger only once';
  end if;
  if (select source from public.chart_alert_events where id = first_event) <> 'browser' then
    raise exception 'A signed-in claim is the browser';
  end if;
  if (select trigger_count from public.chart_alerts where id = once_alert) <> 1 then
    raise exception 'The claim must count the trigger';
  end if;

  -- `every-time`: throttled for 60 s.
  if public.claim_chart_alert_trigger(every_alert, 'Every', 'c', 'm') is null then
    raise exception 'The first claim of an every-time alert must win';
  end if;
  if public.claim_chart_alert_trigger(every_alert, 'Every', 'c', 'm') is not null then
    raise exception 'An every-time alert must wait 60 s';
  end if;

  -- Email off: an event and no outbox row.
  if public.claim_chart_alert_trigger(quiet_alert, 'Quiet', 'c', 'm') is null then
    raise exception 'An alert without email still triggers';
  end if;

  -- Paused alerts do not trigger.
  update public.chart_alerts set paused = true, client_updated_at = now() where id = quiet_alert;
end;
$$;

reset role;

do $$
declare
  once_alert uuid := (select id from public.chart_alerts where client_id = 'alert:once');
  every_alert uuid := (select id from public.chart_alerts where client_id = 'alert:every');
  quiet_alert uuid := (select id from public.chart_alerts where client_id = 'alert:quiet');
  server_event uuid;
begin
  if (select count(*) from public.chart_alert_email_outbox) <> 2 then
    raise exception 'Only alerts with email on queue an email, got %',
      (select count(*) from public.chart_alert_email_outbox);
  end if;
  if exists (select 1 from public.chart_alert_email_outbox where alert_id = quiet_alert) then
    raise exception 'An alert with email off must not queue an email';
  end if;
  if (select status from public.chart_alert_email_outbox where alert_id = once_alert) <> 'pending' then
    raise exception 'A queued email starts pending';
  end if;

  perform pg_temp.act_as_server();
  if public.claim_chart_alert_trigger(quiet_alert, 'Quiet', 'c', 'm') is not null then
    raise exception 'A paused alert must not trigger';
  end if;

  -- Past the throttle the server claims it, recorded as the server.
  update public.chart_alerts set last_triggered_at = now() - interval '61 seconds' where id = every_alert;
  server_event := public.claim_chart_alert_trigger(every_alert, 'Every', 'c', 'm');
  if server_event is null then raise exception 'A claim after the throttle must win'; end if;
  if (select source from public.chart_alert_events where id = server_event) <> 'server' then
    raise exception 'A claim with no user id is the server';
  end if;

  -- Unsubscribed: the trigger is logged, no email is queued.
  update public.chart_alerts
  set email_unsubscribed_at = now(), last_triggered_at = now() - interval '61 seconds'
  where id = every_alert;
  server_event := public.claim_chart_alert_trigger(every_alert, 'Every', 'c', 'm');
  if server_event is null
    or exists (select 1 from public.chart_alert_email_outbox where event_id = server_event)
  then
    raise exception 'An unsubscribed alert logs the trigger and queues no email';
  end if;
end;
$$;

-- Edits: renaming keeps trigger state; changing a condition resets it; email on again
-- clears the unsubscribe.
select pg_temp.act_as('10000000-0000-4000-8000-000000000001');
set local role authenticated;
do $$
declare
  once_alert uuid := (select id from public.chart_alerts where client_id = 'alert:once');
  every_alert uuid := (select id from public.chart_alerts where client_id = 'alert:every');
begin
  update public.chart_alerts
  set definition = pg_temp.definition('once', true, 'Renamed'), client_updated_at = now()
  where id = once_alert;
  if (select trigger_count from public.chart_alerts where id = once_alert) <> 1 then
    raise exception 'A rename must keep trigger state';
  end if;

  update public.chart_alerts
  set definition = pg_temp.definition('once', true, 'Renamed', 200), client_updated_at = now()
  where id = once_alert;
  if (select trigger_count from public.chart_alerts where id = once_alert) <> 0
    or (select last_triggered_at from public.chart_alerts where id = once_alert) is not null
  then
    raise exception 'A changed condition must reset trigger state';
  end if;

  update public.chart_alerts
  set definition = pg_temp.definition('every-time', false), client_updated_at = now()
  where id = every_alert;
  update public.chart_alerts
  set definition = pg_temp.definition('every-time', true), client_updated_at = now()
  where id = every_alert;
  if (select email_unsubscribed_at from public.chart_alerts where id = every_alert) is not null then
    raise exception 'Switching email on again must clear the unsubscribe';
  end if;

  -- Clear log.
  delete from public.chart_alert_events;
  if exists (select 1 from public.chart_alert_events) then
    raise exception 'An account must be able to clear its log';
  end if;
end;
$$;
reset role;

do $$
begin
  if (select count(*) from public.chart_alert_events
      where user_id = '10000000-0000-4000-8000-000000000002') <> 0 then
    raise exception 'The other account had no events to lose';
  end if;
  if (select count(*) from public.chart_alert_email_outbox) <> 3 then
    raise exception 'Clearing the log must not cancel queued email';
  end if;
end;
$$;

-- The 100-alert limit, and an upsert of an existing alert at the limit.
select pg_temp.act_as('10000000-0000-4000-8000-000000000001');
set local role authenticated;
do $$
declare
  owner_id uuid := '10000000-0000-4000-8000-000000000001';
  denied boolean := false;
begin
  insert into public.chart_alerts (user_id, client_id, definition, time_zone, client_updated_at)
  select owner_id, 'alert:bulk-' || n, pg_temp.definition('once', false), 'UTC', now()
  from generate_series(1, 97) as n;
  if (select count(*) from public.chart_alerts where deleted_at is null) <> 100 then
    raise exception 'The fixture must reach 100 alerts';
  end if;

  begin
    insert into public.chart_alerts (user_id, client_id, definition, time_zone, client_updated_at)
    values (owner_id, 'alert:101', pg_temp.definition('once', false), 'UTC', now());
  exception when sqlstate 'PT409' then denied := true;
  end;
  if not denied then raise exception 'The 101st alert must be refused'; end if;

  insert into public.chart_alerts (user_id, client_id, definition, time_zone, client_updated_at)
  values (owner_id, 'alert:bulk-1', pg_temp.definition('once', false, 'Upserted'), 'UTC', now())
  on conflict (user_id, client_id) do update
  set definition = excluded.definition, client_updated_at = excluded.client_updated_at;
  if (select definition ->> 'name' from public.chart_alerts where client_id = 'alert:bulk-1') <> 'Upserted' then
    raise exception 'An upsert of an existing alert at the limit must succeed';
  end if;

  -- A tombstone frees a slot; bringing it back counts again.
  update public.chart_alerts set deleted_at = now(), client_updated_at = now()
  where client_id = 'alert:bulk-2';
  insert into public.chart_alerts (user_id, client_id, definition, time_zone, client_updated_at)
  values (owner_id, 'alert:after-delete', pg_temp.definition('once', false), 'UTC', now());
  denied := false;
  begin
    update public.chart_alerts set deleted_at = null, client_updated_at = now()
    where client_id = 'alert:bulk-2';
  exception when sqlstate 'PT409' then denied := true;
  end;
  if not denied then raise exception 'Restoring a tombstone past the limit must be refused'; end if;
end;
$$;
reset role;

-- The log keeps a user's newest 500 entries.
do $$
declare
  every_alert uuid := (select id from public.chart_alerts where client_id = 'alert:every');
begin
  perform pg_temp.act_as_server();
  for n in 1..502 loop
    update public.chart_alerts set last_triggered_at = null where id = every_alert;
    if public.claim_chart_alert_trigger(every_alert, 'Every', 'c', 'm') is null then
      raise exception 'Claim % must win', n;
    end if;
  end loop;
  if (select count(*) from public.chart_alert_events
      where user_id = '10000000-0000-4000-8000-000000000001') <> 500 then
    raise exception 'The log must keep 500 entries, has %',
      (select count(*) from public.chart_alert_events
       where user_id = '10000000-0000-4000-8000-000000000001');
  end if;
end;
$$;

rollback;

\echo '055_chart_alerts tests passed'
