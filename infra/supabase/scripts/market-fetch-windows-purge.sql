-- Apply with psql -X -v ON_ERROR_STOP=1 as the database administrator, once, in the owner's
-- maintenance window, from stdin or -f (not -c and not --single-transaction: the loop commits):
--   psql … < market-fetch-windows-purge.sql
-- Optional: -v keep_days=7 (receipts with bars, 1 to 365) and -v keep_empty_days=31 (empty
-- receipts, 31 to 365; the backfill reader looks back 30 days).
--
-- Deletes market_fetch_windows receipts past retention, the same rule as pruneFetchWindows
-- (services/market-data/src/db.ts): no claim held, and fetched_at older than keep_days for a row
-- with bars or keep_empty_days for an empty one. It walks the heap in ranges of 2000 pages, one
-- transaction per range, so the table is read once and no lock outlives one range. Cancelling it
-- keeps the ranges already deleted. Idempotent: a second run removes nothing. Deleted rows cannot
-- be restored. README.md has the vacuum (full) step that returns the space afterwards.
-- Keep this outside schema migrations: it is maintenance at a time the owner chooses.
\if :{?keep_days}
\else
  \set keep_days 7
\endif
\if :{?keep_empty_days}
\else
  \set keep_empty_days 31
\endif
select coalesce(substring(:'keep_days' from '^[0-9]{1,3}$')::int between 1 and 365, false)
         as keep_days_allowed,
       coalesce(substring(:'keep_empty_days' from '^[0-9]{1,3}$')::int between 31 and 365, false)
         as keep_empty_days_allowed
\gset
\if :keep_days_allowed
\else
  \echo 'keep_days must be an integer from 1 to 365:' :'keep_days'
  do $$ begin raise exception 'market-fetch-windows-purge.sql: keep_days out of range'; end $$;
  \quit
\endif
\if :keep_empty_days_allowed
\else
  \echo 'keep_empty_days must be an integer from 31 to 365:' :'keep_empty_days'
  do $$ begin raise exception 'market-fetch-windows-purge.sql: keep_empty_days out of range'; end $$;
  \quit
\endif
set lock_timeout = '5s';
set statement_timeout = 0;
-- A do body cannot read psql variables; pass them as session settings.
select set_config('purge.keep_days', :'keep_days', false),
       set_config('purge.keep_empty_days', :'keep_empty_days', false)
\gset
\timing on
do $$
declare
  pages bigint := pg_relation_size('public.market_fetch_windows')
    / current_setting('block_size')::int;
  step constant bigint := 2000;
  first_page bigint := 0;
  removed bigint;
  total bigint := 0;
begin
  while first_page <= pages loop
    delete from public.market_fetch_windows
     where ctid >= format('(%s,0)', first_page)::tid
       and ctid < format('(%s,0)', first_page + step)::tid
       and claim_token is null
       and fetched_at < now() - make_interval(days => current_setting('purge.keep_days')::int)
       and (bars > 0
            or fetched_at < now()
                 - make_interval(days => current_setting('purge.keep_empty_days')::int));
    get diagnostics removed = row_count;
    total := total + removed;
    commit;
    perform pg_sleep(0.5);
    first_page := first_page + step;
  end loop;
  raise notice 'market-fetch-windows-purge.sql: removed % rows', total;
end $$;
