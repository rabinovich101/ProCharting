\set ON_ERROR_STOP on

-- Run with psql -f against a stock PostgreSQL as the superuser, in a database of its own (the
-- migrations commit). Every row the assertions write is rolled back.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end;
$$;
alter role service_role bypassrls;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;

create schema if not exists auth;
grant usage on schema auth to anon, authenticated, service_role;
create table if not exists auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
create or replace function auth.uid() returns uuid language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;
grant execute on function auth.uid() to anon, authenticated, service_role;

\ir ../migrations/055_chart_alerts.sql
\ir ../migrations/059_chart_alert_unsubscribe_and_trigger_raise.sql
-- A second application must be harmless.
\ir ../migrations/059_chart_alert_unsubscribe_and_trigger_raise.sql

begin;

insert into auth.users (id, email, email_confirmed_at) values
  ('20000000-0000-4000-8000-000000000001', 'owner@example.invalid', now()),
  ('20000000-0000-4000-8000-000000000002', 'other@example.invalid', now());

insert into public.chart_alerts (id, user_id, client_id, definition, time_zone, client_updated_at)
values (
  '30000000-0000-4000-8000-000000000001',
  '20000000-0000-4000-8000-000000000001',
  'alert:mail',
  jsonb_build_object(
    'symbol', 'BTCUSDT', 'interval', '1m', 'trigger', 'once',
    'notifications', jsonb_build_object('email', true, 'inApp', true)
  ),
  'UTC',
  '2026-12-07T10:00:00Z'
);

create function pg_temp.act_as(user_id uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub', user_id::text, true),
         set_config('request.jwt.claims', jsonb_build_object('sub', user_id, 'role', 'authenticated')::text, true);
$$;

do $$
begin
  if has_function_privilege('authenticated', 'public.unsubscribe_chart_alert_email(uuid)', 'EXECUTE')
    or has_function_privilege('anon', 'public.unsubscribe_chart_alert_email(uuid)', 'EXECUTE')
  then
    raise exception 'Only the service role may unsubscribe';
  end if;
  if not has_function_privilege('service_role', 'public.unsubscribe_chart_alert_email(uuid)', 'EXECUTE') then
    raise exception 'The service role must be able to unsubscribe';
  end if;
  if has_function_privilege('anon', 'public.raise_chart_alert_trigger_state(uuid, timestamptz, bigint, timestamptz)', 'EXECUTE') then
    raise exception 'Signed-out visitors must not raise trigger state';
  end if;
  if not has_function_privilege('authenticated', 'public.raise_chart_alert_trigger_state(uuid, timestamptz, bigint, timestamptz)', 'EXECUTE') then
    raise exception 'Accounts must be able to raise their trigger state';
  end if;
end;
$$;

-- Raise: only upward, only the owner, only the same version, never past now.
select pg_temp.act_as('20000000-0000-4000-8000-000000000002');
set local role authenticated;
do $$
begin
  if public.raise_chart_alert_trigger_state(
    '30000000-0000-4000-8000-000000000001', '2026-12-07T10:00:00Z', 1, now()
  ) then
    raise exception 'Another account must not raise this alert';
  end if;
end;
$$;
reset role;

select pg_temp.act_as('20000000-0000-4000-8000-000000000001');
set local role authenticated;
do $$
declare
  alert_id uuid := '30000000-0000-4000-8000-000000000001';
begin
  if public.raise_chart_alert_trigger_state(alert_id, '2026-12-07T09:00:00Z', 1, now()) then
    raise exception 'Another version of the alert must not be raised';
  end if;
  if not public.raise_chart_alert_trigger_state(
    alert_id, '2026-12-07T10:00:00Z', 1, now() + interval '1 day'
  ) then
    raise exception 'The owner must raise the same version';
  end if;
  if (select trigger_count from public.chart_alerts where id = alert_id) <> 1
    or (select last_triggered_at from public.chart_alerts where id = alert_id) > now()
  then
    raise exception 'The raise must set the count and cap the time at now';
  end if;
  if public.raise_chart_alert_trigger_state(alert_id, '2026-12-07T10:00:00Z', 0, null) then
    raise exception 'A lower count must change nothing';
  end if;
  if (select trigger_count from public.chart_alerts where id = alert_id) <> 1 then
    raise exception 'A raise must never lower the count';
  end if;
  -- The claim now sees a fired once alert.
  if public.claim_chart_alert_trigger(alert_id, 'a', 'c', 'm') is not null then
    raise exception 'A raised once alert must not fire again';
  end if;
end;
$$;
reset role;

-- Unsubscribe: email off in the definition, stamped, version moved on.
set local role service_role;
do $$
declare
  alert_id uuid := '30000000-0000-4000-8000-000000000001';
begin
  if not public.unsubscribe_chart_alert_email(alert_id) then
    raise exception 'The service role must unsubscribe a live alert';
  end if;
  if public.unsubscribe_chart_alert_email('30000000-0000-4000-8000-0000000000ff') then
    raise exception 'An unknown alert reports false';
  end if;
end;
$$;
reset role;

do $$
declare
  stored public.chart_alerts%rowtype;
begin
  select * into stored from public.chart_alerts where id = '30000000-0000-4000-8000-000000000001';
  if stored.definition #>> '{notifications,email}' <> 'false'
    or stored.email_enabled
    or stored.email_unsubscribed_at is null
    or stored.client_updated_at <= '2026-12-07T10:00:00Z'
    or stored.definition #>> '{notifications,inApp}' <> 'true'
  then
    raise exception 'Unsubscribe must switch email off, stamp it and move the version, and keep the rest';
  end if;
end;
$$;

select pg_temp.act_as('20000000-0000-4000-8000-000000000001');
set local role authenticated;
do $$
declare
  denied boolean := false;
  alert_id uuid := '30000000-0000-4000-8000-000000000001';
begin
  -- A tab still holding the copy from before the unsubscribe cannot switch email back on.
  begin
    update public.chart_alerts
    set definition = jsonb_set(definition, '{notifications,email}', 'true'::jsonb),
        client_updated_at = '2026-12-07T10:00:01Z'
    where id = alert_id;
  exception when sqlstate 'PT409' then denied := true;
  end;
  if not denied then raise exception 'A stale copy must not undo the unsubscribe'; end if;

  -- Switching it on again in the dialog is a newer edit and clears the stamp.
  update public.chart_alerts
  set definition = jsonb_set(definition, '{notifications,email}', 'true'::jsonb),
      client_updated_at = now() + interval '1 second'
  where id = alert_id;
  if (select email_unsubscribed_at from public.chart_alerts where id = alert_id) is not null
    or not (select email_enabled from public.chart_alerts where id = alert_id)
  then
    raise exception 'Switching email on again must clear the unsubscribe';
  end if;
end;
$$;
reset role;

rollback;

\echo '059_chart_alert_unsubscribe_and_trigger_raise tests passed'
