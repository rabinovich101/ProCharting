-- OWNER-RUN, POST-DEPLOY, IN TWO RUNS. Takes the bars at Yahoo's old times out of the `30m` series of ^VIX and out of the
-- `15m` and `30m` series of the Treasury yields where the new ones are stored, and keeps every one in
-- public.market_candles_quarantine.
--
-- Run it only after market-data and data-quality run a release with `findBarOpenClocks`
-- (services/market-data/src/upstream/stocks.ts). The release before it stores no new bars.
--
-- What happened: Yahoo starts the half hours of ^VIX's night session at 03:00 and 03:30 New York, though the first price is
-- from 03:15, and the yields' bars of a short day at 10:30, though those of all other days count from 08:20. The lake
-- stored them like that. The new release has them where TradingView has them: 03:15, 03:45 and so on to 09:15, and 10:20, 10:50
-- (`30m`) or 10:20, 10:35 (`15m`). So they replace none of the old ones, and a chart draws both.
--
-- What it does, in one transaction:
--   - It moves an old bar to the quarantine table when the two new bars it lies across are stored. One without them stays,
--     so no half hour goes missing, whatever is read or written meanwhile.
--   - It queues the history walk of a series with an old bar of the last 59 days that has to stay. The auditor then reads the
--     last 60 days from Yahoo and stores the new bars. The nine walks take a few minutes. Right after the deploy all of them
--     wait, and the first run moves next to nothing.
--   - It moves two closing quotes of ^VIX as well, stored as bars of 16:15 (2026-09-18 and 2026-09-23). The lake hides a
--     flat bar at a minute where the series has no real one. With the new night bars a quarter past is no such minute any more.
-- ^VIX's night bars from before the 60 days stay at their old times. They hold the right prices, from their own time on, and
-- Yahoo keeps no 5m rows to make the others of. From 2027-01-26 on that holds for the yields' 2026-11-27 as well.
-- The last bar of a yield's short day can end a few thousandths off the old one. Yahoo's row of 14:00 has later prints on `30m`
-- than on 5m: on 2026-12-24 ^TNX ends at 5.030 now and at 5.034 before, where the day closed at 5.028.
--
-- 1. Dry run (prints the walks that wait and the old bars that it can move or that stay, changes nothing):
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q' < docs/runbooks/2026-12-26-index-bars-at-old-times.sql
-- 2. Apply. Do it again when the dry run shows no walk waiting, until it shows no bar to move either. A walk that still
--    waits, `healthy` or `repaired` and checked since the last apply, is through: Yahoo has no 5m rows there, and the bar stays.
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q -v apply=1' < docs/runbooks/2026-12-26-index-bars-at-old-times.sql
--    Then renew the app's own copy and restart the alerts service: data-quality.md, "Index bars at old times".
-- 3. Undo. It puts the old bars back beside the new ones:
--      insert into public.market_candles (venue, symbol, interval, time, open, high, low, close, volume, ingested_at, source_provider)
--      select venue, symbol, interval, time, open, high, low, close, volume, ingested_at, split_part(quarantine_reason, 'source ', 2)
--        from public.market_candles_quarantine where quarantine_reason like 'bar at an old time, source %'
--      on conflict do nothing;
--    After going back to the release before, the new bars have to go as well, because nothing replaces them there: ^VIX's `30m`
--    bars at 15 and 45 past, and the yields' of 2026-11-27 and 2026-12-24 at 5, 20, 35 and 50 past. The nights since the
--    deploy then have no `30m` bars of ^VIX until that release has read them again: queue its history walk.
\set ON_ERROR_STOP on
-- Only `-v apply=1` commits. `:{?apply}` alone is true for any value, `apply=0` included.
\if :{?apply}
  select :'apply' = '1' as is_apply_confirmed \gset
\else
  \set is_apply_confirmed false
\endif
begin;
-- The candle table has about 100 million rows, and every step here reads it by its primary key. Leave `enable_seqscan` on: see
-- 2026-12-26-overlapping-index-hours.sql.
set local statement_timeout = '15s';
set local lock_timeout = '3s';

-- `old_minutes`: past the hour, where from `from_clock` to `until_clock` only old bars start. `before` and `after`: the
-- minutes from there to the two new bars it lies across. At `edge_clock` a session begins or ends, and there is only one.
-- ^VIX: 04:00 lies across 03:45 and 04:15, 03:00 holds only prices of 03:15, and 16:15 is the close of 16:00. A yield on a
-- short day: 11:00 lies across 10:50 and 11:20 (`30m`) or 10:50 and 11:05 (`15m`). Of 14:00, the last one, Yahoo has one 5m
-- row, and that is in 13:50.
create temporary table old_bars on commit drop as
select series.venue, series.symbol, series.interval, bar.time,
       (select count(*) from public.market_candles as new_bar
         where new_bar.venue = series.venue and new_bar.symbol = series.symbol and new_bar.interval = series.interval
           and new_bar.time in (bar.time + series.before * 60000, bar.time + series.after * 60000)
       ) >= case when bar.clock = series.edge_clock then 1 else 2 end as is_replaced
  from (values
    ('indices', '^VIX', '30m', array[0, 30], time '00:00', time '09:30', -15, 15, time '03:00'),
    ('indices', '^VIX', '30m', array[15, 45], time '09:30', time '24:00', -15, 15, time '16:15'),
    ('bonds', '^TNX', '30m', array[0, 30], time '00:00', time '24:00', -10, 20, time '14:00'),
    ('bonds', '^TYX', '30m', array[0, 30], time '00:00', time '24:00', -10, 20, time '14:00'),
    ('bonds', '^FVX', '30m', array[0, 30], time '00:00', time '24:00', -10, 20, time '14:00'),
    ('bonds', '^IRX', '30m', array[0, 30], time '00:00', time '24:00', -10, 20, time '14:00'),
    ('bonds', '^TNX', '15m', array[0, 15, 30, 45], time '00:00', time '24:00', -10, 5, time '14:00'),
    ('bonds', '^TYX', '15m', array[0, 15, 30, 45], time '00:00', time '24:00', -10, 5, time '14:00'),
    ('bonds', '^FVX', '15m', array[0, 15, 30, 45], time '00:00', time '24:00', -10, 5, time '14:00'),
    ('bonds', '^IRX', '15m', array[0, 15, 30, 45], time '00:00', time '24:00', -10, 5, time '14:00')
  ) as series (venue, symbol, interval, old_minutes, from_clock, until_clock, before, after, edge_clock)
 cross join lateral (
   select time, (to_timestamp(time / 1000) at time zone 'America/New_York')::time as clock
     from public.market_candles
    where venue = series.venue and symbol = series.symbol and interval = series.interval
      and time / 60000 % 60 = any (series.old_minutes)
 ) as bar
 where bar.clock >= series.from_clock and bar.clock < series.until_clock;

-- A walk of these series reaches 60 days back. One day less, because its first bars have no older rows beside them.
create temporary table waiting_walks on commit drop as
select job.venue, job.symbol, job.interval, job.status, job.checked_at
  from (
    select distinct venue, symbol, interval from old_bars
     where not is_replaced and time > (extract(epoch from now() - interval '59 days') * 1000)::bigint
  ) as series
  join public.data_quality_jobs as job
    on job.venue = series.venue and job.symbol = series.symbol and job.interval = series.interval and job.mode = 'history';

select 'walk waits' as step, symbol, interval, status, to_char(checked_at, 'YYYY-MM-DD HH24:MI TZ') as last_checked
  from waiting_walks order by symbol, interval;
select case when is_replaced then 'old bar to move' else 'old bar that stays' end as step, symbol, interval, count(*) as bars,
       to_char(to_timestamp(min(time) / 1000) at time zone 'America/New_York', 'YYYY-MM-DD HH24:MI') as first_bar,
       to_char(to_timestamp(max(time) / 1000) at time zone 'America/New_York', 'YYYY-MM-DD HH24:MI') as last_bar
  from old_bars group by is_replaced, symbol, interval order by is_replaced desc, symbol, interval;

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
   using old_bars as old
   where old.is_replaced and candle.venue = old.venue and candle.symbol = old.symbol
     and candle.interval = old.interval and candle.time = old.time
  returning candle.*
), kept as (
  -- `repaired_at`: the right bars of the time are stored, so `repair-quarantined` has nothing to look for.
  insert into public.market_candles_quarantine as kept
    (venue, symbol, interval, time, open, high, low, close, volume, ingested_at, quarantine_reason, repaired_at)
  select venue, symbol, interval, time, open, high, low, close, volume, ingested_at,
         'bar at an old time, source ' || source_provider, now()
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
