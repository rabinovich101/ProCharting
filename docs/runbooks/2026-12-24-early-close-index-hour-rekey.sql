-- OWNER-RUN, POST-DEPLOY. Moves the last `1h` bar of ^GSPC and ^DJI on New York's short days from 13:00
-- to 12:30, and keeps the bar as it was in public.market_candles_quarantine.
--
-- Run it only after market-data runs a release with `rekeyYahooEarlyCloseIndexRow`
-- (services/market-data/src/upstream/stocks.ts). Under the release before it, the next read of such a
-- day stores the 13:00 bar again.
--
-- What happened: Yahoo's 60m chart of a short day keys the half hour from 12:30 at the close. TradingView
-- has the same prices at 12:30. The other intervals are right: up to `30m` the 13:00 bar is one of its
-- own, and in `4h` to `12h` both times lie in the same bar.
--
-- A 12:30 bar that the new release has stored already stays, and only the 13:00 bar goes. DX-Y.NYB and
-- futures trade on after 13:00 and are not read. It reads the hourly series of the two indices through the primary key and nothing else.
--
-- 1. Dry run (prints the bars, changes nothing):
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q' < docs/runbooks/2026-12-24-early-close-index-hour-rekey.sql
-- 2. Apply:
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q -v apply=1' < docs/runbooks/2026-12-24-early-close-index-hour-rekey.sql
-- A second run finds nothing.
-- 3. Undo, in one transaction (`ingested_at` tells the moved bar from one stored by a later read):
--      begin;
--      delete from public.market_candles as moved using public.market_candles_quarantine as kept
--       where kept.quarantine_reason like 'index hour keyed at an early close, source %'
--         and moved.venue = kept.venue and moved.symbol = kept.symbol and moved.interval = kept.interval
--         and moved.time = kept.time - 1800000 and moved.ingested_at = kept.ingested_at;
--      insert into public.market_candles (venue, symbol, interval, time, open, high, low, close, volume, ingested_at, source_provider)
--      select venue, symbol, interval, time, open, high, low, close, volume, ingested_at, split_part(quarantine_reason, 'source ', 2)
--        from public.market_candles_quarantine where quarantine_reason like 'index hour keyed at an early close, source %'
--      on conflict do nothing;
--      commit;
\set ON_ERROR_STOP on
begin;
set local statement_timeout = '30s';
set local lock_timeout = '3s';
-- The candle table has about 100 million rows. No step here may read it whole.
set local enable_seqscan = off;

create temporary table late_hours on commit drop as
select candle.*
  -- NYSE's 13:00 closes since 2020-07-27, as in 2026-12-23-early-close-bars-quarantine.sql.
  from unnest(array[
    '2020-11-27', '2020-12-24', '2021-11-26', '2022-11-25', '2023-07-03', '2023-11-24', '2024-07-03',
    '2024-11-29', '2024-12-24', '2025-07-03', '2025-11-28', '2025-12-24', '2026-11-27', '2026-12-24'
  ]::date[]) as short_day
 cross join unnest(array['^GSPC', '^DJI']) as index_symbol
 cross join lateral (
   select * from public.market_candles
    where venue = 'indices' and symbol = index_symbol and interval = '1h'
      and time = (extract(epoch from (short_day + time '13:00') at time zone 'America/New_York') * 1000)::bigint
      and source_provider in ('yahoo', 'legacy')
 ) as candle;

select 'found' as step, late.symbol,
       to_char(to_timestamp(late.time / 1000) at time zone 'America/New_York', 'YYYY-MM-DD HH24:MI') as new_york,
       late.open, late.high, late.low, late.close, late.volume, late.source_provider,
       exists (select 1 from public.market_candles as held
                where held.venue = late.venue and held.symbol = late.symbol and held.interval = late.interval
                  and held.time = late.time - 1800000) as has_half_past_bar
  from late_hours as late order by late.time, late.symbol;

\if :{?apply}
with kept as (
  insert into public.market_candles_quarantine as kept
    (venue, symbol, interval, time, open, high, low, close, volume, ingested_at, quarantine_reason)
  select venue, symbol, interval, time, open, high, low, close, volume, ingested_at,
         'index hour keyed at an early close, source ' || source_provider
    from late_hours
  on conflict (venue, symbol, interval, time) do update set
    open = excluded.open, high = excluded.high, low = excluded.low, close = excluded.close,
    volume = excluded.volume, ingested_at = excluded.ingested_at,
    quarantine_reason = excluded.quarantine_reason, quarantined_at = now(), repaired_at = null
  returning 1
), moved as (
  insert into public.market_candles
    (venue, symbol, interval, time, open, high, low, close, volume, ingested_at, source_provider)
  select venue, symbol, interval, time - 1800000, open, high, low, close, volume, ingested_at, source_provider
    from late_hours
  on conflict do nothing
  returning 1
), removed as (
  delete from public.market_candles as candle using late_hours as late
   where candle.venue = late.venue and candle.symbol = late.symbol
     and candle.interval = late.interval and candle.time = late.time
  returning 1
)
select 'moved' as step, (select count(*) from kept) as kept, (select count(*) from moved) as moved,
       (select count(*) from removed) as removed;
commit;
\else
rollback;
\endif
