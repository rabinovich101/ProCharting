-- OWNER-RUN, POST-DEPLOY. Makes one `1h` bar, keyed 12:30, of the end of New York's short days in the series
-- of ^GSPC and ^DJI, and keeps the bars as they were in public.market_candles_quarantine.
--
-- Run it only after market-data and data-quality run a release with `mergeYahooEarlyCloseIndexRows`
-- (services/market-data/src/upstream/stocks.ts). Under the release before it, a read on the evening of a
-- short day stores a 13:00 bar again. Applied on 2026-12-25, 20:47Z: 16 bars became 13.
--
-- What happened: on that evening Yahoo's 60m chart has the half hour from 12:30, and at 13:00 the index's last
-- prints after the close. By the next morning 12:30 is empty and 13:00 holds both. Each was stored under the
-- time Yahoo gave it, and no later read takes a stored bar away. TradingView has one bar, at 12:30. The other
-- intervals are right: up to `30m` the 13:00 bar is one of its own, and in `4h` to `12h` both times lie in the
-- same bar.
--
-- The new bar opens with the 12:30 bar, closes with the 13:00 one and has the range of both. The volumes are
-- added, unless the two have the same open or the same close: then one of them is the whole half hour
-- already, and the larger volume counts. A day without a 13:00 bar stays as it is. DX-Y.NYB and futures trade
-- on after 13:00 and are not read. It looks up the two bars of each day by index and reads nothing else.
--
-- 1. Dry run (prints the stored bars and the new ones, changes nothing):
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q' < docs/runbooks/2026-12-24-early-close-index-hour-rekey.sql
-- 2. Apply:
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q -v apply=1' < docs/runbooks/2026-12-24-early-close-index-hour-rekey.sql
-- A second run finds nothing. Then renew the app's copy of both series: data-quality.md, "Bars after an early close".
-- 3. Undo, in one transaction. It takes the new 12:30 bars out and puts the stored ones back:
--      begin;
--      delete from public.market_candles as merged using public.market_candles_quarantine as kept
--       where kept.quarantine_reason like 'index hour keyed at an early close, source %'
--         and merged.venue = kept.venue and merged.symbol = kept.symbol and merged.interval = kept.interval
--         and merged.time = kept.time - 1800000;
--      insert into public.market_candles (venue, symbol, interval, time, open, high, low, close, volume, ingested_at, source_provider)
--      select venue, symbol, interval, time, open, high, low, close, volume, ingested_at, split_part(quarantine_reason, 'source ', 2)
--        from public.market_candles_quarantine where quarantine_reason like 'index hour % at an early close, source %'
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
set local statement_timeout = '30s';
set local lock_timeout = '3s';
-- The candle table has about 100 million rows. No step here may read it whole.
set local enable_seqscan = off;

-- Every 13:00 bar, and the 12:30 bar beside it where there is one. The limits and the full key make each bar a
-- lookup of its own: joined plainly, production compared every hourly bar with every other (12 s).
create temporary table stored_hours on commit drop as
select candle.*, close_time
  -- NYSE's 13:00 closes since 2020-07-27, as in 2026-12-23-early-close-bars-quarantine.sql.
  from unnest(array[
    '2020-11-27', '2020-12-24', '2021-11-26', '2022-11-25', '2023-07-03', '2023-11-24', '2024-07-03',
    '2024-11-29', '2024-12-24', '2025-07-03', '2025-11-28', '2025-12-24', '2026-11-27', '2026-12-24'
  ]::date[]) as short_day
 cross join unnest(array['^GSPC', '^DJI']) as index_symbol
 cross join lateral (
   select time as close_time from public.market_candles
    where venue = 'indices' and symbol = index_symbol and interval = '1h'
      and time = (extract(epoch from (short_day + time '13:00') at time zone 'America/New_York') * 1000)::bigint
      and source_provider in ('yahoo', 'legacy')
    limit 1
 ) as late
 cross join unnest(array[0, 1800000]) as before_close
 cross join lateral (
   select * from public.market_candles
    where venue = 'indices' and symbol = index_symbol and interval = '1h' and time = close_time - before_close
    limit 1
 ) as candle;

create temporary table last_hours on commit drop as
select late.venue, late.symbol, late.interval, late.time - 1800000 as time,
       coalesce(half.open, late.open) as open, greatest(half.high, late.high) as high,
       least(half.low, late.low) as low, late.close,
       case when half.open = late.open or half.close = late.close then greatest(half.volume, late.volume)
            else coalesce(half.volume, 0) + late.volume end as volume,
       late.ingested_at, late.source_provider
  from stored_hours as late
  left join stored_hours as half on half.symbol = late.symbol and half.time = late.time - 1800000
 where late.time = late.close_time;

select step, symbol, to_char(to_timestamp(time / 1000) at time zone 'America/New_York', 'YYYY-MM-DD HH24:MI') as new_york,
       open, high, low, close, volume, source_provider
  from (
    select 'stored' as step, symbol, time, close_time, open, high, low, close, volume, source_provider
      from stored_hours
    union all
    select 'new', symbol, time, time + 1800000, open, high, low, close, volume, source_provider
      from last_hours
  ) as hours
 order by close_time, symbol, step desc, time;

\if :is_apply_confirmed
with kept as (
  insert into public.market_candles_quarantine as kept
    (venue, symbol, interval, time, open, high, low, close, volume, ingested_at, quarantine_reason)
  select venue, symbol, interval, time, open, high, low, close, volume, ingested_at,
         case when time = close_time then 'index hour keyed at an early close, source '
              else 'index hour cut at an early close, source ' end || source_provider
    from stored_hours
  on conflict (venue, symbol, interval, time) do update set
    open = excluded.open, high = excluded.high, low = excluded.low, close = excluded.close,
    volume = excluded.volume, ingested_at = excluded.ingested_at,
    quarantine_reason = excluded.quarantine_reason, quarantined_at = now(), repaired_at = null
  returning 1
), written as (
  insert into public.market_candles
    (venue, symbol, interval, time, open, high, low, close, volume, ingested_at, source_provider)
  select venue, symbol, interval, time, open, high, low, close, volume, ingested_at, source_provider
    from last_hours
  on conflict (venue, symbol, interval, time) do update set
    open = excluded.open, high = excluded.high, low = excluded.low, close = excluded.close,
    volume = excluded.volume, source_provider = excluded.source_provider
  returning 1
), removed as (
  delete from public.market_candles as candle using last_hours as hour
   where candle.venue = hour.venue and candle.symbol = hour.symbol
     and candle.interval = hour.interval and candle.time = hour.time + 1800000
  returning 1
)
select 'merged' as step, (select count(*) from kept) as kept, (select count(*) from written) as written,
       (select count(*) from removed) as removed;
commit;
\else
rollback;
\endif
