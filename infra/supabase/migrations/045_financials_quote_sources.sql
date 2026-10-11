-- Financials Phase 4: TradingView's quote websocket and Yahoo's dividend events as two more
-- symbol-keyed document sources (Phase 6 funds reuse 'tradingview-quote'), their availability (one
-- status row per source, upserted with every worker heartbeat), their per-symbol backoff, and their
-- request counts. Nothing here touches financials_symbols' columns or the heartbeat, so a scanner
-- older or newer than this file runs against it unchanged.
--
-- financials_source_failures
--   One row per symbol and source while that source keeps failing for the symbol; deleted on
--   success or on a settled empty answer. The worker retries at now() + least(2^attempts * 15 min,
--   24 h). It never counts toward financials_symbols.attempts.
--
-- financials_source_status
--   One row per source: enabled, disabled (its switch is off) or paused (circuit or hourly budget)
--   until paused_until, and the document revision the worker writes. GET /financials reads a row
--   whose beat_at is older than 2 minutes as no source at all.
--
-- Replay-safe: every change is guarded by the catalog (026, 042). The live worker and endpoint hold
-- these tables, so the DDL retries in 2-second lock attempts, in the endpoint's lock order
-- (financials_symbols, financials_documents, then financials_runs), and also on deadlock.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '240s';

do $$
declare
  attempt integer := 0;
begin
  loop
    attempt := attempt + 1;
    begin
      -- 1. financials_symbols (SHARE ROW EXCLUSIVE once, for the foreign key).
      if to_regclass('public.financials_source_failures') is null then
        create table public.financials_source_failures (
          symbol text not null references public.financials_symbols (symbol) on delete cascade,
          source text not null,
          attempts integer not null,
          next_attempt_at timestamptz not null,
          last_error text not null,
          failed_at timestamptz not null default now(),
          constraint financials_source_failures_pk primary key (symbol, source),
          constraint financials_source_failures_source
            check (source in ('tradingview-quote', 'yahoo-dividends')),
          constraint financials_source_failures_attempts check (attempts > 0)
        );
      end if;
      -- 2. financials_documents. The guard reads pg_get_constraintdef's rendering:
      -- CHECK ((source = ANY (ARRAY['sec-statements'::text, 'tradingview'::text, ...]))).
      if not exists (
        select 1 from pg_catalog.pg_constraint
         where conrelid = 'public.financials_documents'::regclass
           and conname = 'financials_documents_source'
           and pg_catalog.pg_get_constraintdef(oid) like '%''tradingview-quote''%'
           and pg_catalog.pg_get_constraintdef(oid) like '%''yahoo-dividends''%'
      ) then
        alter table public.financials_documents drop constraint if exists financials_documents_source;
        alter table public.financials_documents add constraint financials_documents_source
          check (source in ('sec-statements', 'tradingview', 'tradingview-quote', 'yahoo-dividends'));
      end if;
      -- 3. financials_runs (catalog-only defaults).
      if not exists (select 1 from pg_catalog.pg_attribute
                      where attrelid = 'public.financials_runs'::regclass
                        and attname = 'yahoo_requests' and not attisdropped) then
        alter table public.financials_runs
          add column quote_sessions integer not null default 0,
          add column quote_symbols integer not null default 0,
          add column yahoo_requests integer not null default 0;
      end if;
      exit;
    exception when lock_not_available or deadlock_detected then
      if attempt >= 60 then raise; end if;
      perform pg_sleep(1);
    end;
  end loop;
end $$;

create table if not exists public.financials_source_status (
  source text primary key,
  state text not null,
  reason text,
  paused_until timestamptz,
  failures integer not null default 0,
  last_success_at timestamptz,
  last_failure_at timestamptz,
  last_error text,
  content_revision smallint not null default 1,
  beat_at timestamptz not null,
  constraint financials_source_status_source check (source in ('tradingview-quote', 'yahoo-dividends')),
  constraint financials_source_status_state check (state in ('enabled', 'disabled', 'paused')),
  constraint financials_source_status_paused check ((state = 'paused') = (paused_until is not null)),
  constraint financials_source_status_failures check (failures >= 0)
);

do $$
begin
  if not (select relrowsecurity from pg_catalog.pg_class where oid = 'public.financials_source_status'::regclass) then
    alter table public.financials_source_status enable row level security;
  end if;
  if not (select relrowsecurity from pg_catalog.pg_class where oid = 'public.financials_source_failures'::regclass) then
    alter table public.financials_source_failures enable row level security;
  end if;
end $$;

revoke all on public.financials_source_status, public.financials_source_failures from public, anon, authenticated;
grant select, insert, update, delete on public.financials_source_status, public.financials_source_failures
  to service_role;

commit;
