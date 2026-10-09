\set ON_ERROR_STOP on

-- Run against a dedicated, empty database: migration 044 commits its own transaction, so the
-- tables it creates stay. The checks after it run in a transaction that is rolled back.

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
-- Every deploy that changes any migration replays the whole phase.
\ir ../migrations/044_company_financials.sql

begin;

do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'financials_symbols', 'financials_filers', 'financials_documents', 'financials_runs',
    'financials_worker_heartbeat'
  ] loop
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

  if not has_sequence_privilege('service_role', 'public.financials_runs_id_seq', 'USAGE') then
    raise exception 'The scanner role must be able to number runs';
  end if;
  if not (select reloptions @> array['fillfactor=70'] from pg_class
           where oid = 'public.financials_symbols'::regclass) then
    raise exception 'financials_symbols must keep room for HOT updates (fillfactor 70)';
  end if;
  if (select pg_get_expr(indpred, indrelid) from pg_index
       where indexrelid = 'public.financials_symbols_claim_idx'::regclass) <> '(requested_at IS NOT NULL)' then
    raise exception 'The claim index must cover requested rows only';
  end if;
  if to_regclass('public.financials_symbols_cik_idx') is null
    or to_regclass('public.financials_symbols_last_viewed_at_idx') is null
    or to_regclass('public.financials_runs_started_at_idx') is null then
    raise exception 'A financials index is missing';
  end if;
end;
$$;

set local role service_role;

insert into public.financials_symbols (symbol, exchange, cik, requested_at, priority)
values ('BRK.B', 'NYSE', '0001067983', now(), 0);
insert into public.financials_symbols (symbol, exchange, last_viewed_at, requested_at, priority)
values ('MSFT', 'NASDAQ', '-infinity', now(), 3);
insert into public.financials_filers (cik, latest_periodic_accession, checked_at)
values ('0001067983', '0001193125-26-000001', now());
insert into public.financials_documents
  (entity_kind, entity_key, source, schema_version, status, content_hash, document, as_of)
values
  ('cik', '0001067983', 'sec-statements', 1, 'ready', repeat('a', 64), '{"source":"sec-statements"}', '2026-06-30'),
  ('symbol', 'BRK.B', 'tradingview', 1, 'empty', null, null, null);
insert into public.financials_runs (sec_requests) values (2);
insert into public.financials_worker_heartbeat (beat_at, state) values (now(), 'idle');
update public.financials_worker_heartbeat set state = 'quiet-window', beat_at = now();

do $$
begin
  if (select view_kind from public.financials_symbols where symbol = 'BRK.B') <> 'company'
    or (select attempts from public.financials_symbols where symbol = 'BRK.B') <> 0 then
    raise exception 'Registry defaults are wrong';
  end if;
  if (select status from public.financials_runs) <> 'running' then
    raise exception 'A run starts as running';
  end if;
  if (select count(*) from public.financials_documents) <> 2 then
    raise exception 'The service role must read its documents';
  end if;
  delete from public.financials_runs;
end;
$$;

-- Each constraint the worker relies on rejects what it is there to reject.
do $$
declare
  rejected integer := 0;
begin
  begin
    insert into public.financials_symbols (symbol, cik) values ('BAD1', '320193');
  exception when check_violation then rejected := rejected + 1;
  end;
  begin
    insert into public.financials_symbols (symbol, view_kind) values ('BAD2', 'etf');
  exception when check_violation then rejected := rejected + 1;
  end;
  begin
    insert into public.financials_symbols (symbol, priority) values ('BAD3', 4);
  exception when check_violation then rejected := rejected + 1;
  end;
  begin
    insert into public.financials_documents (entity_kind, entity_key, source, schema_version, status)
    values ('symbol', 'AAPL', 'sec-statements', 1, 'empty');
  exception when check_violation then rejected := rejected + 1;
  end;
  begin
    insert into public.financials_documents (entity_kind, entity_key, source, schema_version, status)
    values ('cik', '320193', 'sec-statements', 1, 'empty');
  exception when check_violation then rejected := rejected + 1;
  end;
  begin
    insert into public.financials_documents (entity_kind, entity_key, source, schema_version, status)
    values ('symbol', 'AAPL', 'tradingview', 1, 'ready');
  exception when check_violation then rejected := rejected + 1;
  end;
  begin
    insert into public.financials_documents
      (entity_kind, entity_key, source, schema_version, status, content_hash, document)
    values ('symbol', 'AAPL', 'tradingview', 1, 'empty', repeat('b', 64), '{}');
  exception when check_violation then rejected := rejected + 1;
  end;
  begin
    insert into public.financials_documents
      (entity_kind, entity_key, source, schema_version, status, content_hash, document)
    values ('symbol', 'AAPL', 'tradingview', 1, 'ready', repeat('B', 64), '{}');
  exception when check_violation then rejected := rejected + 1;
  end;
  begin
    insert into public.financials_runs (status) values ('cancelled');
  exception when check_violation then rejected := rejected + 1;
  end;
  begin
    insert into public.financials_worker_heartbeat (id, beat_at, state) values (2, now(), 'idle');
  exception when check_violation then rejected := rejected + 1;
  end;
  begin
    update public.financials_worker_heartbeat set state = 'stopped';
  exception when check_violation then rejected := rejected + 1;
  end;
  if rejected <> 11 then
    raise exception 'Expected 11 rejected writes, got %', rejected;
  end if;
end;
$$;

reset role;
set local role anon;
do $$
begin
  begin
    perform symbol from public.financials_symbols;
    raise exception 'Anonymous reads must be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.financials_documents set status = 'empty';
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
    perform document from public.financials_documents;
    raise exception 'Account user reads must be denied';
  exception when insufficient_privilege then null;
  end;
end;
$$;

reset role;
-- RLS still denies rows if a future grant accidentally restores SELECT.
grant select on public.financials_symbols, public.financials_documents to anon, authenticated;
set local role anon;
do $$
begin
  if exists (select 1 from public.financials_symbols) or exists (select 1 from public.financials_documents) then
    raise exception 'RLS must deny anonymous financials rows';
  end if;
end;
$$;
reset role;
set local role authenticated;
do $$
begin
  if exists (select 1 from public.financials_documents) then
    raise exception 'RLS must deny account user financials rows';
  end if;
end;
$$;
reset role;

rollback;
\echo 'Company financials migration, replay, constraints, grants and RLS verified.'
