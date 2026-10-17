-- Financials Phase 6: a fund's websocket documents as two sources of their own (decision 1,
-- 2026-10-17). 'tradingview-fund' is the quote websocket's fund session (fund info, classification
-- codes, exposure, up to 1,000 holdings, payouts, About); 'tradingview-fund-series' is the chart
-- websocket's daily AUM and fund-flow series. Each gets its own status row, its own per-symbol
-- backoff and its own run counts, so a fund answer that overflows or fails never pauses the
-- companies' 'tradingview-quote' source. A fund's scan document stays under 'tradingview'.
--
-- The three source checks of 044/045 are widened to the six sources; the four run columns count
-- the fund sockets and symbols, and the series sockets and series, of a pass (default 0).
--
-- Nothing here touches financials_symbols or the heartbeat, and every new check is a superset, so
-- a scanner older than this file runs against it unchanged; 045 replayed after it changes nothing
-- (its guards find the names they look for).
--
-- Replay-safe: every change is guarded by the catalog (045). The live worker and endpoint hold
-- these tables, so the DDL retries in 2-second lock attempts, in the endpoint's read order
-- (financials_documents, financials_source_status, financials_source_failures, then
-- financials_runs), and also on deadlock.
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
      -- 1. financials_documents. The guard reads pg_get_constraintdef's rendering, where a name is
      -- quoted ('tradingview-fund'::text), so 'tradingview-fund' never matches the series' name.
      if not exists (
        select 1 from pg_catalog.pg_constraint
         where conrelid = 'public.financials_documents'::regclass
           and conname = 'financials_documents_source'
           and pg_catalog.pg_get_constraintdef(oid) like '%''tradingview-fund''%'
           and pg_catalog.pg_get_constraintdef(oid) like '%''tradingview-fund-series''%'
      ) then
        alter table public.financials_documents drop constraint if exists financials_documents_source;
        alter table public.financials_documents add constraint financials_documents_source
          check (source in ('sec-statements', 'tradingview', 'tradingview-quote', 'yahoo-dividends',
                            'tradingview-fund', 'tradingview-fund-series'));
      end if;
      -- 2. financials_source_status.
      if not exists (
        select 1 from pg_catalog.pg_constraint
         where conrelid = 'public.financials_source_status'::regclass
           and conname = 'financials_source_status_source'
           and pg_catalog.pg_get_constraintdef(oid) like '%''tradingview-fund''%'
           and pg_catalog.pg_get_constraintdef(oid) like '%''tradingview-fund-series''%'
      ) then
        alter table public.financials_source_status drop constraint if exists financials_source_status_source;
        alter table public.financials_source_status add constraint financials_source_status_source
          check (source in ('tradingview-quote', 'yahoo-dividends', 'tradingview-fund',
                            'tradingview-fund-series'));
      end if;
      -- 3. financials_source_failures.
      if not exists (
        select 1 from pg_catalog.pg_constraint
         where conrelid = 'public.financials_source_failures'::regclass
           and conname = 'financials_source_failures_source'
           and pg_catalog.pg_get_constraintdef(oid) like '%''tradingview-fund''%'
           and pg_catalog.pg_get_constraintdef(oid) like '%''tradingview-fund-series''%'
      ) then
        alter table public.financials_source_failures drop constraint if exists financials_source_failures_source;
        alter table public.financials_source_failures add constraint financials_source_failures_source
          check (source in ('tradingview-quote', 'yahoo-dividends', 'tradingview-fund',
                            'tradingview-fund-series'));
      end if;
      -- 4. financials_runs (catalog-only defaults).
      if not exists (select 1 from pg_catalog.pg_attribute
                      where attrelid = 'public.financials_runs'::regclass
                        and attname = 'fund_series_symbols' and not attisdropped) then
        alter table public.financials_runs
          add column fund_sessions integer not null default 0,
          add column fund_symbols integer not null default 0,
          add column fund_series_sessions integer not null default 0,
          add column fund_series_symbols integer not null default 0;
      end if;
      exit;
    exception when lock_not_available or deadlock_detected then
      if attempt >= 60 then raise; end if;
      perform pg_sleep(1);
    end;
  end loop;
end $$;

commit;
