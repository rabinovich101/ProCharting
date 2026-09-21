-- The scanner reads fundamentals by symbol and evaluates filters in scanner-core.
-- These unused secondary indexes amplify the worker's full-universe refreshes.
-- Half-full pages can hold a complete replacement generation within one transaction,
-- keeping unchanged symbol keys in their existing index entries (HOT updates).
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

drop index if exists public.scanner_fundamentals_market_cap_idx;
drop index if exists public.scanner_fundamentals_sector_idx;
drop index if exists public.scanner_fundamentals_industry_idx;
drop index if exists public.scanner_fundamentals_index_ids_idx;
alter table public.scanner_fundamentals set (fillfactor = 50);

commit;

-- Existing bloated heaps need a separately scheduled VACUUM (FULL, ANALYZE) after
-- their writers have stopped. Never put that blocking rewrite in replayed migrations.
