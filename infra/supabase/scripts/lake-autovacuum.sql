-- Apply with psql -X -v ON_ERROR_STOP=1 as the database administrator, after a vacuum of
-- market_candles has completed (lake-vacuum.sql, or the autovacuum pass that started on its own
-- on 2026-12-08). Before that, these thresholds would make autovacuum restart the full pass at
-- once.
-- market_candles' default autovacuum triggers are 20% of the table (14.6M dead or inserted rows),
-- which a table changing about 360k rows a day does not reach between statistics resets. Fixed
-- thresholds make autovacuum visit every few days, when only the pages changed since the last
-- visit need work, at a rate the disk can share.
-- The analyze thresholds set by migration 056 are separate storage parameters and stay as they are.
-- Keep this outside schema migrations: it decides when a vacuum starts.
set lock_timeout = '5s';
alter table public.market_candles set (
  autovacuum_vacuum_scale_factor = 0,
  autovacuum_vacuum_threshold = 500000,
  autovacuum_vacuum_insert_scale_factor = 0,
  autovacuum_vacuum_insert_threshold = 1000000,
  autovacuum_vacuum_cost_delay = 20,
  autovacuum_vacuum_cost_limit = 20
);
