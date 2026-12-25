-- OWNER-RUN, POST-DEPLOY. Takes the bars out that Yahoo left at the 13:00 close of New York's short
-- days in the regular intraday series of stocks, and keeps every one in
-- public.market_candles_quarantine.
--
-- Run it only after market-data and data-quality run a release with `omitYahooEarlyCloseRows`
-- (services/market-data/src/upstream/stocks.ts). Under the release before it, the next read of such a
-- day stores the bar again.
--
-- What happened: Yahoo ends every intraday chart of a short day with a row keyed at the close, the
-- closing auction or the first bar of the post-market. SIP has no regular bar at that time, so nothing
-- replaced it. TradingView shows none. Where a thin stock had not traded for hours, that row alone also
-- became a `4h`, `8h` or `12h` bar, keyed before the close (ACCS `4h`, 2025-07-03 12:00).
--
-- What it does, in one transaction: finds the bars from the close to the end of each short day below and
-- the `4h` to `12h` bars that hold nothing but such a row, checks against the stored SIP bars that each of
-- those days was short, and with `apply` moves them to the quarantine table. The candle triggers queue the
-- scanner rows. Extended hours, indices, futures and listings outside the US are not read.
--
-- Run it outside US market hours: the candle table is on a slow disk, and the search can take two minutes.
-- To cover another short day, add it to `short_days`.
--
-- 1. Dry run (prints the counts, changes nothing):
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q' < docs/runbooks/2026-12-23-early-close-bars-quarantine.sql
-- 2. Apply:
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q -v apply=1' < docs/runbooks/2026-12-23-early-close-bars-quarantine.sql
-- A second run finds nothing.
-- 3. Undo:
--      insert into public.market_candles (venue, symbol, interval, time, open, high, low, close, volume, ingested_at, source_provider)
--      select venue, symbol, interval, time, open, high, low, close, volume, ingested_at, split_part(quarantine_reason, 'source ', 2)
--        from public.market_candles_quarantine where quarantine_reason like 'after an early close, source %'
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
-- The candle table has about 100 million rows. No step here may read it whole.
set local enable_seqscan = off;

create temporary table late_bars (
  day date, symbol text, interval text, time bigint, source_provider text
) on commit drop;

do $$
declare
  -- NYSE's 13:00 closes since the first SIP bars (2020-07-27).
  short_days constant date[] := array[
    '2020-11-27', '2020-12-24', '2021-11-26', '2022-11-25', '2023-07-03', '2023-11-24', '2024-07-03',
    '2024-11-29', '2024-12-24', '2025-07-03', '2025-11-28', '2025-12-24', '2026-11-27', '2026-12-24'];
  short_day date;
  bar_interval text;
  open_time bigint;
  close_time bigint;
  end_time bigint;
  bar_start bigint;
  has_sip_bars boolean;
begin
  foreach short_day in array short_days loop
    open_time := extract(epoch from (short_day + time '09:30') at time zone 'America/New_York') * 1000;
    close_time := extract(epoch from (short_day + time '13:00') at time zone 'America/New_York') * 1000;
    end_time := extract(epoch from (short_day + time '24:00') at time zone 'America/New_York') * 1000;
    -- One range of market_candles_venue_interval_time_idx at a time, with literals: joined with the days, the
    -- planner reads the whole table. Only US tickers: a listing elsewhere trades on (005935.KS's Friday
    -- starts on New York's Thursday evening).
    foreach bar_interval in array array['1m', '5m', '15m', '30m', '1h', '4h', '8h', '12h'] loop
      execute format(
        $query$insert into late_bars
               select %L, symbol, interval, time, source_provider from public.market_candles
                where venue = 'stocks' and interval = %L and time >= %s and time < %s
                  and symbol ~ '^[A-Z]{1,5}(\.[A-Z])?$'$query$,
        short_day, bar_interval, close_time, end_time);
    end loop;

    -- A bar of four hours or more starts before the close. It holds only the row at the close where it has
    -- no volume and the lake has no shorter bar in it. Its first hourly row starts at half past. Only
    -- stocks SIP serves: Yahoo sends no such row for the others.
    foreach bar_interval in array array['4h', '8h', '12h'] loop
      bar_start := close_time - close_time % (rtrim(bar_interval, 'h')::bigint * 3600000);
      execute format(
        $query$insert into late_bars
               select %L, symbol, interval, time, source_provider from public.market_candles as held
                where venue = 'stocks' and interval = %L and time = %s and volume = 0
                  and source_provider in ('yahoo', 'legacy') and symbol ~ '^[A-Z]{1,5}(\.[A-Z])?$'
                  and exists (
                    select 1 from public.market_candles as daily
                     where daily.venue = 'stocks' and daily.symbol = held.symbol and daily.interval = '1d'
                       and daily.time = %s and daily.source_provider = 'alpaca_sip')
                  and not exists (
                    select 1 from public.market_candles as shorter
                     where shorter.venue = 'stocks' and shorter.symbol = held.symbol
                       and shorter.interval in ('1m', '5m', '15m', '30m', '1h')
                       and shorter.time >= %s and shorter.time < %s)$query$,
        short_day, bar_interval, bar_start, open_time, bar_start + 1800000, close_time);
    end loop;
    continue when not exists (select 1 from late_bars where day = short_day);

    -- Alpaca's calendar binds SIP's bars to the session. On a short day they end before 13:00.
    execute format(
      $query$select exists (select 1 from public.market_candles
              where venue = 'stocks' and interval in ('5m', '30m', '1h', '4h')
                and time >= %s and time < %s and source_provider = 'alpaca_sip')$query$,
      open_time, close_time) into has_sip_bars;
    if not has_sip_bars or exists (
      select 1 from late_bars where day = short_day and source_provider not in ('yahoo', 'legacy')
    ) then
      raise exception 'The stored SIP bars do not show an early close on %', short_day;
    end if;
  end loop;
end $$;
analyze late_bars;

select 'found' as step, day, interval, source_provider, count(*) as bars,
       to_char(to_timestamp(min(time) / 1000) at time zone 'America/New_York', 'HH24:MI') as first_bar,
       to_char(to_timestamp(max(time) / 1000) at time zone 'America/New_York', 'HH24:MI') as last_bar
  from late_bars group by day, interval, source_provider order by day, interval, source_provider;
select 'found in all' as step, count(*) as bars, count(distinct symbol) as stocks from late_bars;

\if :is_apply_confirmed
with removed as (
  delete from public.market_candles as candle
   using late_bars as late
   where candle.venue = 'stocks' and candle.symbol = late.symbol
     and candle.interval = late.interval and candle.time = late.time
     and candle.source_provider = late.source_provider
  returning candle.*
), kept as (
  insert into public.market_candles_quarantine as kept
    (venue, symbol, interval, time, open, high, low, close, volume, ingested_at, quarantine_reason)
  select venue, symbol, interval, time, open, high, low, close, volume, ingested_at,
         'after an early close, source ' || source_provider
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
