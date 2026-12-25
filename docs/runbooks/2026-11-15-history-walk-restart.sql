-- POST-DEPLOY, OWNER-APPROVED ONLY. Run after the data-quality release that serves prioritized
-- history walks first (`auditCandles` in services/data-quality/src/worker.ts) is live. Before that
-- release, priority_until on a history job changes nothing.
--
-- Why: on 2026-11-15 the stock 1d history walks had passed the boundary of most young listings
-- before PR #720 could mark them, about 3,140 scanner rows had no stored candle at the 52W opening,
-- and the history queue ran about four days behind. Choice "Fix data first" (owner, 2026-11-15).
--
-- 1. Restarts (cursor = null) and prioritizes the 1d history walk of every stock series whose
--    scanner row has no `High.52W` (no stored candle at the 52W window's opening). Step 1 of the
--    fresh cycle repairs the last 819 days when the provider serves them; step 2 finds an empty
--    window below a young listing and writes market_ingestion_state.history_start_time (#720).
--    The priority ends at that empty window (or at the end of the cycle), else after 2 days.
-- 2. Prioritizes every never-checked history walk (status 'pending'), which otherwise waits a full
--    round of the universe.
-- 3. Moves the remaining stuck stock 1d history walks (unresolved or unavailable) to the head of
--    the ordinary queue with attempts reset, so the fixed audit retries their window promptly.
--
-- It writes only data_quality_jobs, never a job another worker holds (locked_until in the future).
--
-- Dry run (prints the counts, rolls back):
--   ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q' < docs/runbooks/2026-11-15-history-walk-restart.sql
-- Apply (same counts, commits):
--   ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q -v apply=1' < docs/runbooks/2026-11-15-history-walk-restart.sql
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

-- restart:begin
with candidates as (
  select metrics.symbol
    from public.scanner_metrics as metrics
   where metrics.venue = 'stocks'
     and metrics.interval = '1d'
     and not (metrics.values ? 'High.52W')
),
restarted as (
  update public.data_quality_jobs as job
     set cursor = null,
         attempts = 0,
         next_check_at = now(),
         priority_until = now() + interval '2 days'
    from candidates
   where job.venue = 'stocks'
     and job.symbol = candidates.symbol
     and job.interval = '1d'
     and job.mode = 'history'
     and (job.locked_until is null or job.locked_until <= now())
  returning job.status
)
select 'restarted' as step, status, count(*) as jobs from restarted group by 1, 2 order by 2;
-- restart:end

-- never-checked:begin
with prioritized as (
  update public.data_quality_jobs as job
     set priority_until = greatest(coalesce(job.priority_until, now()), now() + interval '2 days')
   where job.mode = 'history'
     and job.checked_at is null
     and (job.locked_until is null or job.locked_until <= now())
  returning job.venue, job.interval
)
select 'never-checked' as step, venue, interval, count(*) as jobs
  from prioritized group by 1, 2, 3 order by 2, 3;
-- never-checked:end

-- stuck:begin
with retried as (
  update public.data_quality_jobs as job
     set next_check_at = to_timestamp(0),
         attempts = 0
   where job.venue = 'stocks'
     and job.interval = '1d'
     and job.mode = 'history'
     and job.status in ('unresolved', 'unavailable')
     and (job.priority_until is null or job.priority_until <= now())
     and (job.locked_until is null or job.locked_until <= now())
  returning coalesce(job.result -> 'details' ->> 'reason',
                     case when (job.result -> 'details' ->> 'invalid')::int > 0 then 'invalid'
                          when (job.result -> 'details' ->> 'incompleteCoverage')::boolean
                            then 'incompleteCoverage'
                          else 'other' end) as reason
)
select 'stuck' as step, reason, count(*) as jobs from retried group by 1, 2 order by 3 desc;
-- stuck:end

\if :is_apply_confirmed
commit;
\else
rollback;
\endif
