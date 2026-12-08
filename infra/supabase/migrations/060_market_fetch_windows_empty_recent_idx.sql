-- Replaces market_fetch_windows_provider_recent_idx (007) with a partial index over empty windows.
--
-- The only reader that needs fetched_at order is findRecentEmptyWindowCoveringEnd
-- (services/market-data/src/db.ts), whose predicate carries `bars = 0`. Every other reader is a
-- primary-key range or point read. The full index received an entry for every receipt the audit
-- writes (about 100k a day) and for every live-tail completion, for one backfill-only reader.
--
-- No explicit transaction: concurrent index DDL cannot run inside one, and each statement is
-- idempotent. A replay of 007 recreates the old index; this file then drops it again.
set lock_timeout = 0;

do $$
begin
  if exists (
    select 1 from pg_index idx
    join pg_class cls on cls.oid = idx.indexrelid
    join pg_namespace ns on ns.oid = cls.relnamespace
    where ns.nspname = 'public' and cls.relname = 'market_fetch_windows_empty_recent_idx'
      and not idx.indisvalid
  ) then
    execute 'drop index if exists public.market_fetch_windows_empty_recent_idx';
    raise notice 'dropped an invalid market_fetch_windows_empty_recent_idx';
  end if;
end $$;

create index concurrently if not exists market_fetch_windows_empty_recent_idx
  on public.market_fetch_windows (venue, symbol, interval, provider, fetched_at desc)
  where bars = 0;

drop index concurrently if exists public.market_fetch_windows_provider_recent_idx;
