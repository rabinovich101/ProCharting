\set ON_ERROR_STOP on

-- Run against a dedicated, empty database: migrations 044 and 045 commit their own transactions,
-- so the tables they create stay. The checks after them run in a transaction that is rolled back.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end;
$$;
alter role service_role bypassrls;
grant usage on schema public to anon, authenticated, service_role;
-- Supabase grants broad table privileges by default; the migration must narrow them.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;

\ir ../migrations/044_company_financials.sql
\ir ../migrations/045_financials_quote_sources.sql
create temporary table widened_source_check as
select oid from pg_constraint
 where conrelid = 'public.financials_documents'::regclass and conname = 'financials_documents_source';
-- Every deploy that changes any migration replays the whole phase: the widened check stays put.
\ir ../migrations/045_financials_quote_sources.sql
\ir ../migrations/045_financials_quote_sources.sql

begin;

do $$
declare
  table_name text;
begin
  if (select oid from pg_constraint
       where conrelid = 'public.financials_documents'::regclass
         and conname = 'financials_documents_source') <> (select oid from widened_source_check) then
    raise exception 'A replay of 045 must not rebuild financials_documents_source';
  end if;
  if (select pg_get_constraintdef(oid) from pg_constraint
       where conrelid = 'public.financials_documents'::regclass
         and conname = 'financials_documents_source')
     <> 'CHECK ((source = ANY (ARRAY[''sec-statements''::text, ''tradingview''::text, '
        '''tradingview-quote''::text, ''yahoo-dividends''::text])))' then
    raise exception 'financials_documents_source must name the four sources';
  end if;

  foreach table_name in array array['financials_source_status', 'financials_source_failures'] loop
    if not (select relrowsecurity from pg_class where oid = format('public.%I', table_name)::regclass) then
      raise exception '% must have RLS enabled', table_name;
    end if;
    if has_table_privilege('anon', format('public.%I', table_name), 'SELECT')
      or has_table_privilege('authenticated', format('public.%I', table_name), 'SELECT')
      or has_table_privilege('anon', format('public.%I', table_name), 'INSERT')
      or has_table_privilege('authenticated', format('public.%I', table_name), 'UPDATE') then
      raise exception 'Ordinary users must have no grant on %', table_name;
    end if;
    if not (
      has_table_privilege('service_role', format('public.%I', table_name), 'SELECT')
      and has_table_privilege('service_role', format('public.%I', table_name), 'INSERT')
      and has_table_privilege('service_role', format('public.%I', table_name), 'UPDATE')
      and has_table_privilege('service_role', format('public.%I', table_name), 'DELETE')
    ) then
      raise exception 'The scanner role must read and write %', table_name;
    end if;
  end loop;
end;
$$;

set local role service_role;

insert into public.financials_symbols (symbol, exchange) values ('BRK.B', 'NYSE');
insert into public.financials_documents
  (entity_kind, entity_key, source, schema_version, status, content_hash, document, as_of)
values
  ('symbol', 'BRK.B', 'tradingview-quote', 1, 'ready', repeat('a', 64), '{"source":"tradingview-quote"}', '2026-08-01'),
  ('symbol', 'BRK.B', 'yahoo-dividends', 1, 'ready', repeat('b', 64), '{"source":"yahoo-dividends"}', null),
  ('symbol', 'AAPL', 'tradingview-quote', 1, 'empty', null, null, null),
  ('symbol', 'AAPL', 'yahoo-dividends', 1, 'empty', null, null, null);
insert into public.financials_source_status (source, state, beat_at)
values ('tradingview-quote', 'enabled', now()), ('yahoo-dividends', 'disabled', now());
update public.financials_source_status
   set state = 'paused', reason = 'refused', paused_until = now() + interval '30 minutes',
       failures = 1, last_failure_at = now(), last_error = 'refused', beat_at = now()
 where source = 'tradingview-quote';
insert into public.financials_source_failures (symbol, source, attempts, next_attempt_at, last_error)
values ('BRK.B', 'tradingview-quote', 1, now() + interval '30 minutes', 'quote: no answer within 15 s'),
       ('BRK.B', 'yahoo-dividends', 2, now() + interval '1 hour', 'yahoo: HTTP 502');
insert into public.financials_runs (sec_requests) values (1);

do $$
begin
  if (select count(*) from public.financials_documents) <> 4 then
    raise exception 'The service role must read the quote and Yahoo documents';
  end if;
  if (select content_revision from public.financials_source_status where source = 'yahoo-dividends') <> 1
    or (select failures from public.financials_source_status where source = 'yahoo-dividends') <> 0 then
    raise exception 'Status row defaults are wrong';
  end if;
  if (select quote_sessions + quote_symbols + yahoo_requests from public.financials_runs) <> 0 then
    raise exception 'A run counts no quote or Yahoo request until the worker writes them';
  end if;
  if (select failed_at from public.financials_source_failures
       where source = 'yahoo-dividends') is null then
    raise exception 'A failure row stamps failed_at';
  end if;
end;
$$;

-- Each constraint rejects what it is there to reject: exactly six writes.
do $$
declare
  rejected integer := 0;
begin
  begin
    insert into public.financials_documents (entity_kind, entity_key, source, schema_version, status)
    values ('cik', '0000320193', 'tradingview-quote', 1, 'empty');
  exception when check_violation then rejected := rejected + 1;
  end;
  begin
    insert into public.financials_documents (entity_kind, entity_key, source, schema_version, status)
    values ('symbol', 'AAPL', 'yahoo', 1, 'empty');
  exception when check_violation then rejected := rejected + 1;
  end;
  begin
    update public.financials_source_status set state = 'paused', paused_until = null
     where source = 'yahoo-dividends';
  exception when check_violation then rejected := rejected + 1;
  end;
  begin
    update public.financials_source_status set state = 'open' where source = 'yahoo-dividends';
  exception when check_violation then rejected := rejected + 1;
  end;
  begin
    insert into public.financials_source_failures (symbol, source, attempts, next_attempt_at, last_error)
    values ('BRK.B', 'tradingview', 1, now(), 'x');
  exception when check_violation then rejected := rejected + 1;
  end;
  begin
    update public.financials_source_failures set attempts = 0 where source = 'yahoo-dividends';
  exception when check_violation then rejected := rejected + 1;
  end;
  if rejected <> 6 then
    raise exception 'Expected 6 rejected writes, got %', rejected;
  end if;
end;
$$;

-- A failure row lives only as long as its symbol: the prune's delete takes it along.
delete from public.financials_symbols where symbol = 'BRK.B';
do $$
begin
  if exists (select 1 from public.financials_source_failures) then
    raise exception 'Failure rows must go with their symbol';
  end if;
end;
$$;

reset role;
set local role anon;
do $$
begin
  begin
    perform state from public.financials_source_status;
    raise exception 'Anonymous reads must be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.financials_source_failures;
    raise exception 'Anonymous writes must be denied';
  exception when insufficient_privilege then null;
  end;
end;
$$;

reset role;
set local role authenticated;
do $$
begin
  begin
    perform last_error from public.financials_source_failures;
    raise exception 'Account user reads must be denied';
  exception when insufficient_privilege then null;
  end;
end;
$$;

reset role;
-- RLS still denies rows if a future grant accidentally restores SELECT.
insert into public.financials_symbols (symbol, exchange) values ('KO', 'NYSE');
insert into public.financials_source_failures (symbol, source, attempts, next_attempt_at, last_error)
values ('KO', 'yahoo-dividends', 1, now(), 'x');
grant select on public.financials_source_status, public.financials_source_failures to anon, authenticated;
set local role anon;
do $$
begin
  if exists (select 1 from public.financials_source_status)
    or exists (select 1 from public.financials_source_failures) then
    raise exception 'RLS must deny anonymous source rows';
  end if;
end;
$$;
reset role;

rollback;
\echo 'Financials quote sources migration, replay, constraints, grants and RLS verified.'
