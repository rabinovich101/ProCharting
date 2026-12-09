-- Adds a partial index over empty fetch windows for findRecentEmptyWindowCoveringEnd
-- (services/market-data/src/db.ts), whose predicate carries `bars = 0`. Few receipts are empty, so
-- the index is small and stays cached, and a receipt with bars never writes to it.
--
-- market_fetch_windows_provider_recent_idx (007) stays: the 1 h cooldown reader
-- (wasWindowFetchedRecently, gapfill.ts) plans on it, and its primary-key fallback reads thousands
-- of buffers on a series with many windows until receipts past retention have been purged.
-- Dropping it is a later migration.
--
-- No explicit transaction: concurrent index DDL cannot run inside one, and each statement is
-- idempotent.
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
