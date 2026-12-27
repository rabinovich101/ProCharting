-- OWNER-RUN, POST-DEPLOY, IN TWO RUNS. Takes the old `1h` bars of ^VIX and the Treasury yields out of the lake
-- where the new ones are stored, and keeps every one in public.market_candles_quarantine.
-- DONE: ran on production on 2026-12-26 at 15:14 and 15:16 UTC. 20 walks, 611 bars moved.
--
-- Run it only after market-data and data-quality run a release with `OVERLAPPING_HOUR_OPEN_CLOCKS`
-- (services/market-data/src/upstream/stocks.ts). Under the release before it the auditor stores the old bars again.
--
-- What happened: Yahoo's 60m rows of these indices also hold the last 20 to 50 minutes before their key, and the
-- lake stored them like that. ^VIX's are keyed on the full hour. The new release has its hours where TradingView
-- has them, at a quarter past in the night session and at half past in the day, and the yields' at 20 past also on
-- short days. So they replace none of the old ones, and a chart draws both. On 97 days since 2026-07-16 ^VIX also has
-- old bars at half past, which Yahoo served on two evenings. They look like new ones until the auditor has corrected
-- them.
--
-- What it does, in one transaction:
--   - It queues the history walks of the 20 series (`1h` to `12h`) that the new release has not been through. Each is
--     one window: the auditor reads the last 60 days from Yahoo, corrects the bars whose times stay the same and
--     adds the ones at the new times. All of them take a few minutes.
--   - It moves an old `1h` bar to the quarantine table when such a walk has been over the new bar of its hour. One
--     without a new bar stays, so no hour goes missing, whatever is read or written meanwhile. Right after the deploy
--     every walk waits, so the first run moves nothing.
--   - It moves nothing of a series that has a bar at one of the new times which Yahoo did not serve the walk: that one is
--     an old bar. The dry run lists such a series as held.
-- Bars from before the 60 days stay as they are: Yahoo keeps no 5m rows to make them of. The bars the auditor corrects
-- in place are not copied. It does that after the deploy in any case, and Yahoo's 60m rows still give the old ones, but
-- for ^VIX's at half past.
--
-- 1. Dry run (prints the walks that wait, the series held and the bars it can move by now, changes nothing):
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q' < docs/runbooks/2026-12-26-overlapping-index-hours.sql
-- 2. Apply. Do it again when the dry run shows no walk waiting, until it shows no bar to move either:
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q -v apply=1' < docs/runbooks/2026-12-26-overlapping-index-hours.sql
--    Then renew the app's own copy: data-quality.md, "Overlapping index hours".
-- 3. Undo. It puts the old bars back beside the new ones:
--      insert into public.market_candles (venue, symbol, interval, time, open, high, low, close, volume, ingested_at, source_provider)
--      select venue, symbol, interval, time, open, high, low, close, volume, ingested_at, split_part(quarantine_reason, 'source ', 2)
--        from public.market_candles_quarantine where quarantine_reason like 'overlapping hour, source %'
--      on conflict do nothing;
--    After going back to the release before, the new bars have to go as well, because nothing replaces them there:
--    in interval '1h' ^VIX's at 15 and 30 past, and the yields' at 20 past on short days (2026-11-27, 2026-12-24).
\set ON_ERROR_STOP on
-- Only `-v apply=1` commits. `:{?apply}` alone is true for any value, `apply=0` included.
\if :{?apply}
  select :'apply' = '1' as is_apply_confirmed \gset
\else
  \set is_apply_confirmed false
\endif
begin;
-- The candle table has about 100 million rows, and every step here reads it by its primary key, in a second or two. Leave
-- `enable_seqscan` on: switched off, it also puts a penalty on the small tables below, so high that the planner no longer
-- tells a lookup by key from a read of every `1h` row.
set local statement_timeout = '15s';
set local lock_timeout = '3s';

-- `start_minutes`: past the hour, where the new hours start. `replaced_by`: the minutes from an old bar's time to
-- the start of the new bar of its hour. ^VIX: 10:00 is 09:30 now, 04:00 at night 04:15. A yield on a short day:
-- 10:30 is 10:20, and 14:00, the row at the close, lies in 13:20.
create temporary table overlapping_series on commit drop as
select * from (values
  ('indices', '^VIX', array[15, 30], array[-30, 15]),
  ('bonds', '^TNX', array[20], array[-10, -40]),
  ('bonds', '^TYX', array[20], array[-10, -40]),
  ('bonds', '^FVX', array[20], array[-10, -40]),
  ('bonds', '^IRX', array[20], array[-10, -40])
) as series (venue, symbol, start_minutes, replaced_by);

-- The new release lets a walk of these series reach 60 days back, the one before it 730.
create temporary table waiting_walks on commit drop as
select job.venue, job.symbol, job.interval, job.status, job.checked_at
  from overlapping_series as series
  join public.data_quality_jobs as job on job.venue = series.venue and job.symbol = series.symbol
 where job.mode = 'history' and job.interval in ('1h', '4h', '8h', '12h')
   and (job.status not in ('healthy', 'repaired')
        or coalesce((job.result -> 'details' ->> 'retentionStart')::numeric, 0)
             < extract(epoch from now() - interval '100 days') * 1000);

-- Where the `1h` walk of a series has been, once it is through, and how many bars Yahoo served it there.
create temporary table walked_series on commit drop as
select series.*, (job.result ->> 'checked')::integer as served,
       (job.result -> 'details' ->> 'start')::bigint as first_time,
       (job.result -> 'details' ->> 'latestProviderTime')::bigint as last_time
  from overlapping_series as series
  join public.data_quality_jobs as job
    on job.venue = series.venue and job.symbol = series.symbol and job.interval = '1h' and job.mode = 'history'
 where not exists (
   select 1 from waiting_walks as waiting where waiting.symbol = series.symbol and waiting.interval = '1h'
 );

-- Where Yahoo has no 5m rows of an hour, the walk leaves an old bar at a new time as it is. Then more bars are stored
-- at the new times than Yahoo served, and it does not show which one is old. Nothing of such a series is moved.
create temporary table held_series on commit drop as
select walked.symbol, hours.stored, walked.served
  from walked_series as walked
 cross join lateral (
   select count(*) as stored from public.market_candles
    where venue = walked.venue and symbol = walked.symbol and interval = '1h'
      and time between walked.first_time and walked.last_time
      and time / 60000 % 60 = any (walked.start_minutes)
 ) as hours
 where hours.stored <> walked.served;

-- No new bar is older than 60 days before the release, so nothing before 2026-10-27 is read.
create temporary table replaced_hours on commit drop as
select hour.*
  from walked_series as walked
 cross join lateral (
   select * from public.market_candles
    where venue = walked.venue and symbol = walked.symbol and interval = '1h'
      and time >= (extract(epoch from timestamptz '2026-10-27 00:00Z') * 1000)::bigint
      and time / 60000 % 60 <> all (walked.start_minutes)
 ) as hour
 where not exists (select 1 from held_series as held where held.symbol = walked.symbol) and (
   select true from public.market_candles as new_hour
    where new_hour.venue = hour.venue and new_hour.symbol = hour.symbol and new_hour.interval = '1h'
      and new_hour.time in (hour.time + walked.replaced_by[1] * 60000, hour.time + walked.replaced_by[2] * 60000)
      and new_hour.time between walked.first_time and walked.last_time
    limit 1
 );

select 'walk waits' as step, symbol, interval, status, to_char(checked_at, 'YYYY-MM-DD HH24:MI TZ') as last_checked
  from waiting_walks order by symbol, rtrim(interval, 'h')::integer;
select 'series held' as step, symbol, stored, served from held_series order by symbol;
select 'old bar to move' as step, symbol, count(*) as bars,
       to_char(to_timestamp(min(time) / 1000) at time zone 'America/New_York', 'YYYY-MM-DD HH24:MI') as first_bar,
       to_char(to_timestamp(max(time) / 1000) at time zone 'America/New_York', 'YYYY-MM-DD HH24:MI') as last_bar
  from replaced_hours group by symbol order by symbol;

\if :is_apply_confirmed
with queued as (
  update public.data_quality_jobs as job
     set cursor = null, attempts = 0, next_check_at = now(), priority_until = now() + interval '1 day'
    from waiting_walks as waiting
   where job.venue = waiting.venue and job.symbol = waiting.symbol and job.interval = waiting.interval
     and job.mode = 'history' and (job.locked_until is null or job.locked_until <= now())
  returning 1
), removed as (
  delete from public.market_candles as candle
   using replaced_hours as replaced
   where candle.venue = replaced.venue and candle.symbol = replaced.symbol
     and candle.interval = replaced.interval and candle.time = replaced.time
  returning candle.*
), kept as (
  -- `repaired_at`: the right bar of the hour is stored, so `repair-quarantined` has nothing to look for.
  insert into public.market_candles_quarantine as kept
    (venue, symbol, interval, time, open, high, low, close, volume, ingested_at, quarantine_reason, repaired_at)
  select venue, symbol, interval, time, open, high, low, close, volume, ingested_at,
         'overlapping hour, source ' || source_provider, now()
    from removed
  on conflict (venue, symbol, interval, time) do update set
    open = excluded.open, high = excluded.high, low = excluded.low, close = excluded.close,
    volume = excluded.volume, ingested_at = excluded.ingested_at,
    quarantine_reason = excluded.quarantine_reason, quarantined_at = now(), repaired_at = excluded.repaired_at
  returning 1
)
select 'done' as step, (select count(*) from queued) as walks_queued, (select count(*) from removed) as bars_removed,
       (select count(*) from kept) as bars_kept;
commit;
\else
rollback;
\endif
