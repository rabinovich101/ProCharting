-- Drops five indexes no statement in the repository can use (database audit, 2026-12).
--
-- market_series_revisions_updated_idx (037): the only filter on updated_at compares it with
--   clock_timestamp(), which is volatile and cannot be an index condition. The index made every
--   revision bump a non-HOT update.
-- scanner_refresh_queue_claimable_idx (021): the claim orders by enqueued_at, which an index led
--   by locked_until cannot provide. It made every claim and release non-HOT.
-- symbol_directory_sector_idx, symbol_directory_industry_idx (027): nothing filters the directory
--   by either column.
-- symbol_directory_name_prefix_idx (022): the search's name predicates are unanchored.
--
-- No explicit transaction: `drop index concurrently` cannot run inside one. Each statement is
-- idempotent. A replay of 021, 022, 027 or 037 recreates its index (their tables are small) and
-- this file drops it again.
set lock_timeout = '5s';
drop index concurrently if exists public.market_series_revisions_updated_idx;
drop index concurrently if exists public.scanner_refresh_queue_claimable_idx;
drop index concurrently if exists public.symbol_directory_sector_idx;
drop index concurrently if exists public.symbol_directory_industry_idx;
drop index concurrently if exists public.symbol_directory_name_prefix_idx;
