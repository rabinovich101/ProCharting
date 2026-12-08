-- Refreshes market_candles' planner statistics about once a day.
--
-- The default autoanalyze threshold is 10% of the table: 7.3M changed rows at 73M rows, while the
-- table changes about 360k rows a day and the change counters reset on a crash. Statistics were
-- never refreshed (the `time` histogram ended at 2026-10-05), so every range past that date was
-- estimated at 1 row (todo.md, "Database index and query audit (2026-12-08)"). A fixed threshold of
-- 300,000 changed rows is about one ANALYZE a day.
--
-- This changes only the analyze thresholds. The VACUUM thresholds stay at their defaults; the open
-- item "Autovacuum never processes `market_candles`" in todo.md is separate. Setting a storage
-- parameter updates the catalog only and is idempotent on replay.

begin;
set local lock_timeout = '5s';

alter table public.market_candles set (
  autovacuum_analyze_scale_factor = 0,
  autovacuum_analyze_threshold = 300000
);

commit;
