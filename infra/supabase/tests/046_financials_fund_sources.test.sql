\set ON_ERROR_STOP on

-- Run against a dedicated, empty database: migrations 044, 045 and 046 commit their own
-- transactions, so the tables they create stay. The checks after them run in a transaction that is
-- rolled back.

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

\ir ../migrations/044_company_financials.sql
\ir ../migrations/045_financials_quote_sources.sql
\ir ../migrations/046_financials_fund_sources.sql
create temporary table widened_source_checks as
select conname, oid from pg_constraint
 where conname in ('financials_documents_source', 'financials_source_status_source',
                   'financials_source_failures_source');
-- Every deploy that changes any migration replays the whole phase: 046 again changes nothing, and
-- 045 after it does not narrow a check back to four or two sources.
\ir ../migrations/046_financials_fund_sources.sql
\ir ../migrations/046_financials_fund_sources.sql
\ir ../migrations/045_financials_quote_sources.sql

begin;

do $$
begin
  if (select count(*) from widened_source_checks) <> 3 then
    raise exception 'Expected the three source checks, got %', (select count(*) from widened_source_checks);
  end if;
  if exists (
    select 1 from widened_source_checks as before
      left join pg_constraint as now on now.conname = before.conname
     where now.oid is distinct from before.oid
  ) then
    raise exception 'A replay of 045 or 046 must not rebuild a source check';
  end if;
  if (select pg_get_constraintdef(oid) from pg_constraint
       where conrelid = 'public.financials_documents'::regclass
         and conname = 'financials_documents_source')
     <> 'CHECK ((source = ANY (ARRAY[''sec-statements''::text, ''tradingview''::text, '
        '''tradingview-quote''::text, ''yahoo-dividends''::text, ''tradingview-fund''::text, '
        '''tradingview-fund-series''::text])))' then
    raise exception 'financials_documents_source must name the six sources';
  end if;
  if (select pg_get_constraintdef(oid) from pg_constraint
       where conrelid = 'public.financials_source_status'::regclass
         and conname = 'financials_source_status_source')
     <> 'CHECK ((source = ANY (ARRAY[''tradingview-quote''::text, ''yahoo-dividends''::text, '
        '''tradingview-fund''::text, ''tradingview-fund-series''::text])))' then
    raise exception 'financials_source_status_source must name the four gated sources';
  end if;
  if (select pg_get_constraintdef(oid) from pg_constraint
       where conrelid = 'public.financials_source_failures'::regclass
         and conname = 'financials_source_failures_source')
     <> 'CHECK ((source = ANY (ARRAY[''tradingview-quote''::text, ''yahoo-dividends''::text, '
        '''tradingview-fund''::text, ''tradingview-fund-series''::text])))' then
    raise exception 'financials_source_failures_source must name the four gated sources';
  end if;
end;
$$;

set local role service_role;

insert into public.financials_symbols (symbol, exchange, view_kind) values ('SPY', 'AMEX', 'fund');
insert into public.financials_documents
  (entity_kind, entity_key, source, schema_version, status, content_hash, document, as_of)
values
  ('symbol', 'SPY', 'tradingview', 1, 'ready', repeat('a', 64), '{"source":"tradingview","kind":"fund-scan"}', null),
  ('symbol', 'SPY', 'tradingview-fund', 1, 'ready', repeat('b', 64), '{"source":"tradingview-fund"}', '2026-10-15'),
  ('symbol', 'SPY', 'tradingview-fund-series', 1, 'ready', repeat('c', 64), '{"source":"tradingview-fund-series"}', '2026-10-16'),
  ('symbol', 'VXX', 'tradingview-fund', 1, 'empty', null, null, null);
insert into public.financials_source_status (source, state, beat_at, content_revision)
values ('tradingview-quote', 'enabled', now(), 2), ('yahoo-dividends', 'enabled', now(), 1),
       ('tradingview-fund', 'enabled', now(), 1), ('tradingview-fund-series', 'disabled', now(), 1);
update public.financials_source_status
   set state = 'paused', reason = 'protocol', paused_until = now() + interval '6 hours',
       failures = 1, last_failure_at = now(), last_error = 'the answer passed 9000000 characters',
       beat_at = now()
 where source = 'tradingview-fund';
insert into public.financials_source_failures (symbol, source, attempts, next_attempt_at, last_error)
values ('SPY', 'tradingview-fund', 1, now() + interval '30 minutes', 'fund: no answer within 15 s'),
       ('SPY', 'tradingview-fund-series', 2, now() + interval '1 hour', 'fund series: series_error');
insert into public.financials_runs (sec_requests) values (1);

do $$
begin
  if (select count(*) from public.financials_documents where entity_key in ('SPY', 'VXX')) <> 4 then
    raise exception 'The service role must read the fund documents';
  end if;
  if (select state from public.financials_source_status where source = 'tradingview-quote') <> 'enabled' then
    raise exception 'A paused fund source must leave the quote source as it is';
  end if;
  if (select fund_sessions + fund_symbols + fund_series_sessions + fund_series_symbols
        from public.financials_runs) <> 0 then
    raise exception 'A run counts no fund socket until the worker writes them';
  end if;
end;
$$;

-- Each widened check still rejects an unknown source: exactly three writes.
do $$
declare
  rejected integer := 0;
begin
  begin
    insert into public.financials_documents (entity_kind, entity_key, source, schema_version, status)
    values ('symbol', 'SPY', 'tradingview-funds', 1, 'empty');
  exception when check_violation then rejected := rejected + 1;
  end;
  begin
    insert into public.financials_source_status (source, state, beat_at)
    values ('tradingview-chart', 'enabled', now());
  exception when check_violation then rejected := rejected + 1;
  end;
  begin
    insert into public.financials_source_failures (symbol, source, attempts, next_attempt_at, last_error)
    values ('SPY', 'tradingview', 1, now(), 'x');
  exception when check_violation then rejected := rejected + 1;
  end;
  if rejected <> 3 then
    raise exception 'Expected 3 rejected writes, got %', rejected;
  end if;
end;
$$;

-- The fund failure rows go with their symbol, as the quote's do.
delete from public.financials_symbols where symbol = 'SPY';
do $$
begin
  if exists (select 1 from public.financials_source_failures) then
    raise exception 'Fund failure rows must go with their symbol';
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
end;
$$;

rollback;
