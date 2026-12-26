-- OWNER-RUN, POST-DEPLOY. Takes the last 60 days of ^VIX's and the Treasury yields' `1h` to `12h` bars out of
-- the lake, so that the next read stores them anew from Yahoo's 5m rows, and keeps every one in
-- public.market_candles_quarantine.
--
-- Run it only after market-data and data-quality run a release with `OVERLAPPING_HOUR_OPEN_CLOCKS`
-- (services/market-data/src/upstream/stocks.ts), and soon after it. Under the release before it, the next read
-- stores the same bars again.
--
-- What happened: Yahoo's 60m rows of these indices also hold the last 20 to 50 minutes before their key, and the
-- lake stored them like that. ^VIX's are keyed on the full hour. The new release has its hours where TradingView
-- has them, at a quarter past in the night session and at half past in the day. So it replaces none of the old
-- ones, and a chart draws both.
--
-- What it does, in one transaction: finds the symbols whose `1h` series still has a bar at one of the old times,
-- and with `apply` moves their bars from the last 60 days, `1h` to `12h`, to the quarantine table. Then each series
-- ends 60 days ago, and a read of its tail fetches everything after that. Bars older than that stay as they are:
-- Yahoo keeps no 5m rows for them. It reads these 20 series by key and nothing else.
--
-- 1. Dry run (prints the bars it would move, changes nothing):
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q' < docs/runbooks/2026-12-26-overlapping-index-hours.sql
-- 2. Apply, and right after it read each series once: data-quality.md, "Overlapping index hours".
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q -v apply=1' < docs/runbooks/2026-12-26-overlapping-index-hours.sql
-- A second run finds nothing.
-- 3. Undo, in one transaction. It takes the new bars out and puts the old ones back. Under the new release the two
--    kinds meet again with the next read, so go back to the release before it first:
--      begin;
--      delete from public.market_candles as candle using (
--        select venue, symbol, interval, min(time) as first_time, min(quarantined_at) as moved_at
--          from public.market_candles_quarantine
--         where quarantine_reason like 'overlapping hour, source %' group by venue, symbol, interval
--      ) as kept
--       where candle.venue = kept.venue and candle.symbol = kept.symbol and candle.interval = kept.interval
--         and candle.time > kept.first_time - 3600000 and candle.ingested_at >= kept.moved_at;
--      insert into public.market_candles (venue, symbol, interval, time, open, high, low, close, volume, ingested_at, source_provider)
--      select venue, symbol, interval, time, open, high, low, close, volume, ingested_at, split_part(quarantine_reason, 'source ', 2)
--        from public.market_candles_quarantine where quarantine_reason like 'overlapping hour, source %'
--      on conflict do nothing;
--      commit;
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
-- The candle table has about 100 million rows. No step here may read it whole.
set local enable_seqscan = off;

-- Yahoo's 5m rows start for the lake 60 days back, less six hours (`clampYahooStart`). An old hour of ^VIX starts
-- half an hour before its key, so the one keyed in the next half hour stays: no new bar can have all of it.
select (extract(epoch from now()) * 1000)::bigint - 60 * 86400000::bigint + 6 * 3600000 + 1800000 as refill_start \gset

-- The minutes past the hour at which the new release starts an hour of each symbol.
create temporary table outdated_symbols on commit drop as
select venue, symbol
  from (values
    ('indices', '^VIX', array[15, 30]),
    ('bonds', '^TNX', array[20]),
    ('bonds', '^TYX', array[20]),
    ('bonds', '^FVX', array[20]),
    ('bonds', '^IRX', array[20])
  ) as series (venue, symbol, start_minutes)
 where (
   select true from public.market_candles as hour
    where hour.venue = series.venue and hour.symbol = series.symbol and hour.interval = '1h'
      and hour.time >= :refill_start and hour.time / 60000 % 60 <> all (series.start_minutes)
    limit 1
 );

create temporary table outdated_bars on commit drop as
select candle.*
  from outdated_symbols as series
 cross join unnest(array['1h', '4h', '8h', '12h']) as bar_interval
 cross join lateral (
   select * from public.market_candles
    where venue = series.venue and symbol = series.symbol and interval = bar_interval
      and time >= :refill_start
 ) as candle;

select 'found' as step, symbol, interval, source_provider, count(*) as bars,
       to_char(to_timestamp(min(time) / 1000) at time zone 'America/New_York', 'YYYY-MM-DD HH24:MI') as first_bar,
       to_char(to_timestamp(max(time) / 1000) at time zone 'America/New_York', 'YYYY-MM-DD HH24:MI') as last_bar
  from outdated_bars group by symbol, interval, source_provider
 order by symbol, rtrim(interval, 'h')::integer, source_provider;

\if :is_apply_confirmed
with removed as (
  delete from public.market_candles as candle
   using outdated_bars as outdated
   where candle.venue = outdated.venue and candle.symbol = outdated.symbol
     and candle.interval = outdated.interval and candle.time = outdated.time
  returning candle.*
), kept as (
  insert into public.market_candles_quarantine as kept
    (venue, symbol, interval, time, open, high, low, close, volume, ingested_at, quarantine_reason)
  select venue, symbol, interval, time, open, high, low, close, volume, ingested_at,
         'overlapping hour, source ' || source_provider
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
