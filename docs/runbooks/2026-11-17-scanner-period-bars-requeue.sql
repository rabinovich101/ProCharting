-- POST-DEPLOY, OWNER-APPROVED ONLY. Run after the scanner release that weighs weekly and monthly
-- bars against a listing's first daily candle (`periodBarsPredateDaily` in
-- services/scanner/src/listing-inception.ts) is live. Before that release the old worker recomputes
-- the queued rows under the old rule and spends the queue entries.
--
-- Why: the rule moves the FROMLISTING answer, the All-time levels and the VWAP completeness of the
-- stock 1d rows whose weekly or monthly bars traded before their first daily candle: 169 of the
-- 14,510 1d rows at FROMLISTING 1 on 2026-11-17 (read-only), all with a verified history start.
-- A snapshot row is recomputed only when its candles or its marker change, so a thin listing can
-- keep the old answer for days.
-- - Not a migration: scripts/deploy-vm.sh applies migrations before it deploys the scanner, and with
--   the queue empty (0 rows on 2026-11-17) the old worker would claim the rows within seconds.
-- - No algo bump: that re-queues every snapshot row (about 75,000 keys) for about 170 answers.
--
-- It queues the 1d snapshot of every stock or index whose 1d row is at FROMLISTING 1 and whose
-- marker carries a verified history start (3,190 rows on 2026-11-17), which covers every row the
-- rule flagged. The worker queues a symbol's 1w and 1M rows only where the daily answer moves. A
-- row the worker holds is raised again, as the candle triggers raise it (021): its lease is reset
-- and the claim's completion no longer matches its stamp.
--
-- Dry run (prints the count, rolls back):
--   ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q' < docs/runbooks/2026-11-17-scanner-period-bars-requeue.sql
-- Apply (same count, commits):
--   ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q -v apply=1' < docs/runbooks/2026-11-17-scanner-period-bars-requeue.sql
-- Then, once the queue has drained, run 2026-11-17-scanner-period-bars-check.sql (read-only).
\set ON_ERROR_STOP on
-- Only `-v apply=1` commits. `:{?apply}` alone is true for any value, `apply=0` included.
\if :{?apply}
  select :'apply' = '1' as is_apply_confirmed \gset
\else
  \set is_apply_confirmed false
\endif
begin;
set local statement_timeout = '60s';
set local lock_timeout = '3s';

with queued as (
  insert into public.scanner_refresh_queue (venue, symbol, interval, enqueued_at)
  select metrics.venue, metrics.symbol, metrics.interval, clock_timestamp()
    from public.scanner_metrics as metrics
    join public.market_ingestion_state as state
      on state.venue = metrics.venue
     and state.symbol = metrics.symbol
     and state.interval = '1d'
   where metrics.venue in ('stocks', 'indices')
     and metrics.interval = '1d'
     and (metrics.values ->> 'FROMLISTING')::float8 = 1
     and state.history_start_time is not null
   order by metrics.venue, metrics.symbol
  on conflict (venue, symbol, interval) do update set
    enqueued_at = excluded.enqueued_at,
    locked_until = null,
    attempts = 0
  returning venue
)
select 'queued' as step, venue, count(*) as rows from queued group by 1, 2 order by 2;

\if :is_apply_confirmed
commit;
\else
rollback;
\endif
