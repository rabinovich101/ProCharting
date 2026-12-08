-- Apply with psql -X -v ON_ERROR_STOP=1 as the database administrator, one table per run, in the
-- owner's maintenance window:
--   psql … -v table=market_fetch_windows < lake-vacuum.sql
-- Optional: -v delay=20 (ms between work rounds, 1 to 100) and -v limit=100 (cost per round).
--
-- A manual VACUUM is not throttled unless vacuum_cost_delay is set: its default is 0. With the
-- costs below, delay 20 and limit 100 allow at most about 500 page reads a second (4 MB/s) and
-- about 165 dirtied pages a second (1.3 MB/s). Doubling the delay halves both and doubles the run.
-- VACUUM does not block reads or writes. It blocks DDL on its table, so no deploy with a migration
-- touching the table may run until it ends. Cancelling it is safe and keeps the pages already
-- cleaned; README.md has the command.
-- Keep this outside schema migrations: it is maintenance at a time the owner chooses.
\if :{?table}
\else
  \echo 'Pass the table: -v table=<name>'
  do $$ begin raise exception 'lake-vacuum.sql: no table given'; end $$;
  \quit
\endif
\if :{?delay}
\else
  \set delay 20
\endif
\if :{?limit}
\else
  \set limit 100
\endif
-- Only the lake tables; delay 1 to 100 ms (0 would be unthrottled); limit 1 to 10000.
select :'table' in ('market_candles', 'market_fetch_windows', 'market_breadth_sessions',
                    'scanner_fundamentals_runs', 'data_quality_leases') as table_allowed,
       coalesce(substring(:'delay' from '^[0-9]{1,3}$')::int between 1 and 100, false)
         as delay_allowed,
       coalesce(substring(:'limit' from '^[0-9]{1,5}$')::int between 1 and 10000, false)
         as limit_allowed
\gset
\if :table_allowed
\else
  \echo 'Not a lake table:' :'table'
  do $$ begin raise exception 'lake-vacuum.sql: table not in the allow-list'; end $$;
  \quit
\endif
\if :delay_allowed
\else
  \echo 'delay must be an integer from 1 to 100 (ms):' :'delay'
  do $$ begin raise exception 'lake-vacuum.sql: delay out of range'; end $$;
  \quit
\endif
\if :limit_allowed
\else
  \echo 'limit must be an integer from 1 to 10000:' :'limit'
  do $$ begin raise exception 'lake-vacuum.sql: limit out of range'; end $$;
  \quit
\endif
set vacuum_cost_delay = :delay;
set vacuum_cost_limit = :limit;
set vacuum_cost_page_hit = 1;
set vacuum_cost_page_miss = 10;
set vacuum_cost_page_dirty = 20;
set maintenance_work_mem = '256MB';
set lock_timeout = '5s';
set statement_timeout = 0;
\timing on
vacuum (verbose, parallel 0, truncate false) public.:"table";
