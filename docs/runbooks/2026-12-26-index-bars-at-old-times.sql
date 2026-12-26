-- OWNER-RUN, POST-DEPLOY, IN TWO RUNS. Takes the bars at Yahoo's old times out of the `30m` series of ^VIX and out of the
-- `15m` and `30m` series of the Treasury yields where the new ones hold their prices, and keeps every one in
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
--   - It queues the history walk of a series with an old bar of the last 59 days that has no new ones beside it. The auditor
--     then reads the last 60 days from Yahoo and stores the new bars. The nine walks take a few minutes.
--   - It moves an old bar to the quarantine table only if scripts/verify-index-bars-at-old-times.mjs has verified it. New bars at
--     both of its times are not enough: where Yahoo lacks rows of its time, they are made of the rows beside them, and a
--     price that only the old bar has would be gone. The check fetches Yahoo's 5m rows anew and looks for each old bar in them.
--     Its list comes on stdin before this script, with the values it compared. A bar that is not on the list, or whose
--     new bars have changed since, stays. Without a list nothing is moved.
--   - It copies a bar first and takes out only what it has copied. A backup that is there already is never overwritten: the
--     bar stays.
--   - It moves two closing quotes of ^VIX as well, stored as bars of 16:15 (2026-09-18 and 2026-09-23). The lake hides a
--     flat bar at a minute where the series has no real one. With the new night bars a quarter past is no such minute any more.
-- What stays: ^VIX's night bars from before the 60 days, which Yahoo's 5m rows no longer reach. They hold the right prices, from
-- their own time on. From 2027-01-26 on the yields' of 2026-11-27 as well. And the yields' bars of 14:00 on a short day that
-- have later prints than Yahoo's 5m rows: 7 of 13 on 2026-12-26.
--
-- 1. Dry run (prints the walks that wait and what becomes of the old bars, changes nothing):
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q' < docs/runbooks/2026-12-26-index-bars-at-old-times.sql
-- 2. Apply, in two runs. The first has no list and only queues the walks:
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q -v apply=1' < docs/runbooks/2026-12-26-index-bars-at-old-times.sql
--    When the dry run shows no walk waiting, make the list, read what it says, and run the script behind it:
--      node scripts/verify-index-bars-at-old-times.mjs > /tmp/verified-index-bars.sql
--      cat /tmp/verified-index-bars.sql docs/runbooks/2026-12-26-index-bars-at-old-times.sql |
--        ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q -v apply=1'
--    Without `-v apply=1` the last command is the dry run of the second run. All steps: data-quality.md, "Index bars at old times".
-- 3. Undo. It puts the old bars back beside the new ones:
--      insert into public.market_candles (venue, symbol, interval, time, open, high, low, close, volume, ingested_at, source_provider)
--      select venue, symbol, interval, time, open, high, low, close, volume, ingested_at, split_part(quarantine_reason, 'source ', 2)
--        from public.market_candles_quarantine where quarantine_reason like 'bar at an old time, source %'
--      on conflict do nothing;
-- 4. Only after going back to the release before, and after the undo: take out the new bars, because nothing replaces them there.
--    These are ^VIX's `30m` bars before 09:30 at 15 and 45 past, and the yields' `15m` and `30m` bars of the two short days. Nothing
--    else, so ^VIX's quotes of 16:15 and every bar of `1h` and longer stay. ^VIX's nights since the deploy then have no `30m`
--    bars until that release has read them again: queue its history walk.
--      delete from public.market_candles
--       where venue = 'indices' and symbol = '^VIX' and interval = '30m' and time / 60000 % 60 in (15, 45)
--         and (to_timestamp(time / 1000) at time zone 'America/New_York')::time < time '09:30';
--      delete from public.market_candles
--       where venue = 'bonds' and symbol in ('^TNX', '^TYX', '^FVX', '^IRX') and interval = '30m' and time / 60000 % 60 in (20, 50)
--         and (to_timestamp(time / 1000) at time zone 'America/New_York')::date in (date '2026-11-27', date '2026-12-24');
--      delete from public.market_candles
--       where venue = 'bonds' and symbol in ('^TNX', '^TYX', '^FVX', '^IRX') and interval = '15m' and time / 60000 % 60 in (5, 20, 35, 50)
--         and (to_timestamp(time / 1000) at time zone 'America/New_York')::date in (date '2026-11-27', date '2026-12-24');
\set ON_ERROR_STOP on
-- Only `-v apply=1` commits. `:{?apply}` alone is true for any value, `apply=0` included.
\if :{?apply}
  select :'apply' = '1' as is_apply_confirmed \gset
\else
  \set is_apply_confirmed false
\endif
-- The list of the check, empty if none came before this script. `old_time` is the old bar, `time` that bar itself or a new one
-- it was compared with.
set client_min_messages = warning;
create temporary table if not exists verified_bars (venue text, symbol text, interval text, old_time bigint, time bigint,
  open double precision, high double precision, low double precision, close double precision);

begin;
-- The candle table has about 100 million rows, and every step here reads it by its primary key. Leave `enable_seqscan` on: see
-- 2026-12-26-overlapping-index-hours.sql.
set local statement_timeout = '15s';
set local lock_timeout = '3s';

-- `old_minutes`: past the hour, where from `from_clock` to `until_clock` only old bars start. `before` and `after`: the
-- minutes from there to the two new bars it lies across. At `edge_clock` a session begins or ends, and there is only one.
-- ^VIX: 04:00 lies across 03:45 and 04:15, 03:00 holds only prices of 03:15, and 16:15 is the close of 16:00. A yield on a
-- short day: 11:00 lies across 10:50 and 11:20 (`30m`) or 10:50 and 11:05 (`15m`), and of 14:00 Yahoo has one 5m row, in 13:50.
create temporary table old_bars on commit drop as
select series.venue, series.symbol, series.interval, bar.time,
       (select count(*) from public.market_candles as new_bar
         where new_bar.venue = series.venue and new_bar.symbol = series.symbol and new_bar.interval = series.interval
           and new_bar.time in (bar.time + series.before * 60000, bar.time + series.after * 60000)
       ) >= case when bar.clock = series.edge_clock then 1 else 2 end as has_new_bars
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

-- The old bars of the list for which everything the check compared is still stored with the same values. `has_backup`: the
-- quarantine table holds another bar in its place, which is more than this script's own copy from an earlier run. A view, so that
-- the write below compares once more, in one snapshot with the copy and the delete.
create temporary view verified_moves as
select bar.*, exists (
         select 1 from public.market_candles_quarantine as kept
          where kept.venue = bar.venue and kept.symbol = bar.symbol and kept.interval = bar.interval and kept.time = bar.time
            and (kept.quarantine_reason not like 'bar at an old time, source %'
                 or (kept.open, kept.high, kept.low, kept.close) is distinct from (bar.open, bar.high, bar.low, bar.close))
       ) as has_backup
  from old_bars
  join (
    select checked.venue, checked.symbol, checked.interval, checked.old_time as time
      from verified_bars as checked
      left join public.market_candles as stored
        on stored.venue = checked.venue and stored.symbol = checked.symbol and stored.interval = checked.interval
       and stored.time = checked.time
     group by 1, 2, 3, 4
    -- The old bar and at least one new one, all of them as the check saw them.
    having bool_or(checked.time = checked.old_time) and count(*) > 1
       and bool_and((stored.open, stored.high, stored.low, stored.close)
                    is not distinct from (checked.open, checked.high, checked.low, checked.close))
  ) as verified using (venue, symbol, interval, time)
  join public.market_candles as bar using (venue, symbol, interval, time);

-- A walk of these series reaches 60 days back. One day less, because its first bars have no older rows beside them.
create temporary table waiting_walks on commit drop as
select job.venue, job.symbol, job.interval, job.status, job.checked_at
  from (
    select distinct venue, symbol, interval from old_bars
     where not has_new_bars and time > (extract(epoch from now() - interval '59 days') * 1000)::bigint
  ) as series
  join public.data_quality_jobs as job
    on job.venue = series.venue and job.symbol = series.symbol and job.interval = series.interval and job.mode = 'history';

select 'walk waits' as step, symbol, interval, status, to_char(checked_at, 'YYYY-MM-DD HH24:MI TZ') as last_checked
  from waiting_walks order by symbol, interval;
select case when not has_backup then 'old bar to move'
            when has_backup then 'stays: another backup is in its place'
            when has_new_bars then 'stays: not on the list, or changed since'
            else 'stays: has no new bars beside it' end as step,
       symbol, interval, count(*) as bars,
       to_char(to_timestamp(min(time) / 1000) at time zone 'America/New_York', 'YYYY-MM-DD HH24:MI') as first_bar,
       to_char(to_timestamp(max(time) / 1000) at time zone 'America/New_York', 'YYYY-MM-DD HH24:MI') as last_bar
  from old_bars left join verified_moves using (venue, symbol, interval, time)
 group by 1, 2, 3 order by 1, 2, 3;

\if :is_apply_confirmed
with queued as (
  update public.data_quality_jobs as job
     set cursor = null, attempts = 0, next_check_at = now(), priority_until = now() + interval '1 day'
    from waiting_walks as waiting
   where job.venue = waiting.venue and job.symbol = waiting.symbol and job.interval = waiting.interval
     and job.mode = 'history' and (job.locked_until is null or job.locked_until <= now())
  returning 1
), kept as (
  -- `repaired_at`: the right bars of the time are stored, so `repair-quarantined` has nothing to look for. A row that is there
  -- already is not written, unless it is this script's own copy of the same bar, and what is not written is not taken out.
  insert into public.market_candles_quarantine as kept
    (venue, symbol, interval, time, open, high, low, close, volume, ingested_at, quarantine_reason, repaired_at)
  select venue, symbol, interval, time, open, high, low, close, volume, ingested_at,
         'bar at an old time, source ' || source_provider, now()
    from verified_moves where not has_backup
  on conflict (venue, symbol, interval, time) do update set quarantined_at = now()
   where kept.quarantine_reason = excluded.quarantine_reason
     and (kept.open, kept.high, kept.low, kept.close, kept.volume)
       = (excluded.open, excluded.high, excluded.low, excluded.close, excluded.volume)
  returning kept.*
), removed as (
  delete from public.market_candles as candle
   using kept
   where candle.venue = kept.venue and candle.symbol = kept.symbol
     and candle.interval = kept.interval and candle.time = kept.time
     and (candle.open, candle.high, candle.low, candle.close) = (kept.open, kept.high, kept.low, kept.close)
  returning 1
)
select 'done' as step, (select count(*) from queued) as walks_queued, (select count(*) from kept) as bars_kept,
       (select count(*) from removed) as bars_removed;
commit;
\else
rollback;
\endif
