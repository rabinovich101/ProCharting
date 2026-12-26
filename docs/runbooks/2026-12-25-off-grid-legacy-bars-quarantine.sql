-- OWNER-RUN. Takes the old bars out of 20 series of stocks (`30m`, `1h`, `4h`) that stand between the bars of the
-- regular session or outside it, and keeps every one in public.market_candles_quarantine.
--
-- What they are: rows from before migration 017, marked `legacy`. The `1h` ones start on the full hour, the lake's
-- at half past. They are adjusted for dividends, so the chart of a stock that pays them jumps between two prices (LMT
-- on 2021-03-05: 339.13, 288.71, 336.58, 288.04). The `30m` and `4h` ones lie before 09:30 or after 16:00 New York. No
-- provider has a bar at these times, so no audit takes them out. Nothing writes such rows any more, and a search of
-- every stock series on 2026-12-25 found them in these 20.
--
-- Which ones go:
--   - one that shares time with the session, where Alpaca has a bar over that time in the same series;
--   - one before or after the session, where Alpaca has the day: its bars are in the series, and no `legacy` bar is
--     left among the regular ones.
-- The others stay: on their days the regular bars are old ones too, all or some of them. A `30m` history walk replaces
-- those. Run the script again after it, and the rest goes. Flat bars without volume are quotes at the close and
-- belong to `repair-terminal-quotes`.
--
-- On 2026-12-25: 49,883 go (49,575 of `1h`, 282 of `30m`, 26 of `4h`) and 1,154 of `30m` stay.
--
-- Run it outside US market hours and the nightly sweep (21:30 to 00:10 UTC). It reads the 20 series by primary key,
-- then moves the bars in one transaction. The candle triggers queue the scanner rows. If it stops at a lock timeout,
-- nothing has moved: run it again.
--
-- 1. Dry run (prints the counts, changes nothing):
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q' < docs/runbooks/2026-12-25-off-grid-legacy-bars-quarantine.sql
-- 2. Apply, then refresh the app's snapshots ("Old bars off the regular grid" in docs/runbooks/data-quality.md):
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q -v apply=1' < docs/runbooks/2026-12-25-off-grid-legacy-bars-quarantine.sql
-- A second run moves nothing until a walk has passed more days.
-- 3. Undo:
--      insert into public.market_candles (venue, symbol, interval, time, open, high, low, close, volume, ingested_at, source_provider)
--      select venue, symbol, interval, time, open, high, low, close, volume, ingested_at, split_part(quarantine_reason, 'source ', 2)
--        from public.market_candles_quarantine where quarantine_reason like 'off the regular grid, source %'
--      on conflict do nothing;
\set ON_ERROR_STOP on
-- Only `-v apply=1` commits. `:{?apply}` alone is true for any value, `apply=0` included.
\if :{?apply}
  select :'apply' = '1' as is_apply_confirmed \gset
\else
  \set is_apply_confirmed false
\endif
begin;
set local statement_timeout = '300s';
set local lock_timeout = '3s';
-- The candle table has over 100 million rows. Without these three, every read of it goes through an index.
set local enable_seqscan = off;
set local enable_hashjoin = off;
set local enable_mergejoin = off;

create temporary table off_grid_bars on commit drop as
select grid.interval, series.symbol, bar.time, bar.new_york,
       case when is_in_session then has_alpaca_at_its_time else has_alpaca and not has_legacy end as goes
  -- A regular bar starts `phase_ms` after a multiple of its length and shares time with the session.
  from (values
    ('30m', 1800000, 0, array['AAPL', 'GOOGL', 'ISRG', 'LMT', 'PG', 'SKHY', 'SMCI', 'SPCX', 'VSH', 'VST']),
    ('1h', 3600000, 1800000, array['AAPL', 'FN', 'GWRE', 'LMT', 'PLTR', 'VSH']),
    ('4h', 14400000, 0, array['CRDO', 'LMT', 'VSH', 'VST'])
  ) as grid(interval, length_ms, phase_ms, symbols)
 cross join unnest(symbols) as series(symbol)
 cross join lateral (
   select candle.time, to_timestamp(candle.time / 1000) at time zone 'America/New_York' as new_york
     from public.market_candles as candle
    where candle.venue = 'stocks' and candle.symbol = series.symbol and candle.interval = grid.interval
      and candle.source_provider = 'legacy' and not (candle.volume = 0 and candle.high = candle.low)
 ) as bar
 cross join lateral (
   select (extract(epoch from (new_york::date + time '09:30') at time zone 'America/New_York') * 1000)::bigint as open_time,
          (extract(epoch from (new_york::date + time '16:00') at time zone 'America/New_York') * 1000)::bigint as close_time
 ) as session
 cross join lateral (select bar.time > open_time - length_ms and bar.time < close_time as is_in_session) as place
 cross join lateral (
   select coalesce(bool_or(regular.source_provider = 'alpaca_sip'), false) as has_alpaca,
          coalesce(bool_or(regular.source_provider = 'alpaca_sip'
            and regular.time > bar.time - length_ms and regular.time < bar.time + length_ms), false) as has_alpaca_at_its_time,
          coalesce(bool_or(regular.source_provider = 'legacy'), false) as has_legacy
     from public.market_candles as regular
    where regular.venue = 'stocks' and regular.symbol = series.symbol and regular.interval = grid.interval
      and regular.time > open_time - length_ms and regular.time < close_time
      and regular.time % length_ms = phase_ms
 ) as day
 where not (is_in_session and bar.time % length_ms = phase_ms);
analyze off_grid_bars;

select interval, symbol, count(*) filter (where goes) as goes, count(*) filter (where not goes) as stays,
       min(new_york) as first, max(new_york) as last
  from off_grid_bars group by interval, symbol order by interval, symbol;
select 'in all' as step, count(*) filter (where goes) as goes, count(*) filter (where not goes) as stays
  from off_grid_bars;

\if :is_apply_confirmed
with removed as (
  delete from public.market_candles as candle
   using off_grid_bars as bar
   where bar.goes and candle.venue = 'stocks' and candle.symbol = bar.symbol
     and candle.interval = bar.interval and candle.time = bar.time
     and candle.source_provider = 'legacy'
  returning candle.*
), kept as (
  insert into public.market_candles_quarantine as kept
    (venue, symbol, interval, time, open, high, low, close, volume, ingested_at, quarantine_reason)
  select venue, symbol, interval, time, open, high, low, close, volume, ingested_at,
         'off the regular grid, source ' || source_provider
    from removed
  on conflict (venue, symbol, interval, time) do update set
    open = excluded.open, high = excluded.high, low = excluded.low, close = excluded.close,
    volume = excluded.volume, ingested_at = excluded.ingested_at,
    quarantine_reason = excluded.quarantine_reason, quarantined_at = now(), repaired_at = null
  returning 1
)
select 'moved' as step, (select count(*) from removed) as removed, count(*) as kept from kept;
commit;
\else
rollback;
\endif
