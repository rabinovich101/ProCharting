-- READ-ONLY census of stock and index 1w rows on Yahoo's Jan 1 grid (keyed at a non-Monday New York
-- midnight). See 2026-10-19-yahoo-1wk-year-start-repair.sql for the defect and the repair.
--
--   scp docs/runbooks/yahoo-1wk-year-start-census.sql procharts:/tmp/census.sql
--   ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -f - < /tmp/census.sql; rm -f /tmp/census.sql'
--
-- A cross-symbol market_candles scan times out on the VM's disk, so every candle read below is a
-- per-symbol primary-key range. Each query takes up to about 105 s.
-- 2026-10-19, before the repair:
--   1. 3,607 stocks (2016, at 12:00Z and growing) and 440 stocks and 10 indices (epoch). A window
--      that ends unresolved logs nothing, so this undercounts (TSLA, UBS, VZ, WMT are missing).
--   2. 31 of 150 symbols, 15,080 rows (7,383 before 2020-07-27).
--   3. 93 series, 23,715 rows.
--   4. 32 series (28 stocks, ^GSPC, ^FVX, ^IRX, ^TNX) with 144 or 145 Thursday rows each, and
--      ^N225 with 144 Tokyo-Thursday rows.
--   5. No rows.
set default_transaction_read_only = on;
set statement_timeout = '115s';
\pset pager off
\timing on

-- 1. Yahoo 1w requests whose start fell at the epoch or in a year-start partial week (UTC).
with w as (
  select venue, symbol, window_start, fetched_at,
         timezone('UTC', to_timestamp(window_start / 1000.0)) s
    from public.market_fetch_windows
   where interval = '1w' and provider = 'yahoo' and venue in ('stocks', 'indices', 'bonds', 'commodities', 'forex')
)
select venue, case when window_start <= 1000 then 'epoch' else to_char(s, 'YYYY') end start_year,
       count(*) windows, count(distinct symbol) symbols,
       min(fetched_at)::date first_fetch, max(fetched_at)::date last_fetch
  from w
 where window_start <= 1000
    or (extract(month from s) = 1
        and extract(day from s) < 1 + ((8 - extract(dow from make_date(extract(year from s)::int, 1, 1))::int) % 7))
 group by 1, 2 order by 1, 2;

-- 2. A pseudo-random 150 of the stocks first stored before 2016-01-04: off-grid rows since
--    2015-12-28 (a 2016 year-start window wrote Friday rows from 2016-01-08).
with s as (
  select symbol from public.market_ingestion_state
   where interval = '1w' and venue = 'stocks' and oldest_time < 1451883600000
   order by md5(symbol || '1w') limit 150
), r as (
  select s.symbol, c.time,
         to_char(timezone('America/New_York', to_timestamp(c.time / 1000.0)), 'Dy HH24') ny_key
    from s
    cross join lateral (
      select time from public.market_candles c
       where c.venue = 'stocks' and c.symbol = s.symbol and c.interval = '1w'
         and c.time >= 1451260800000 and c.time < 1792000000000
    ) c
)
select count(distinct symbol) filter (where ny_key like '% 00' and ny_key <> 'Mon 00') symbols_off_grid,
       count(*) filter (where ny_key like '% 00' and ny_key <> 'Mon 00') rows_off_grid,
       count(*) filter (where ny_key like '% 00' and ny_key <> 'Mon 00' and time < 1595822400000)
         rows_before_2020_07_27,
       string_agg(distinct symbol, ' ') filter (where ny_key like '% 00' and ny_key <> 'Mon 00') symbols
  from r;

-- 3. Listings first stored at a Jan 1 key that is not a Monday (first trade in a year-start week).
with s as (
  select venue, symbol, oldest_time from public.market_ingestion_state
   where interval = '1w' and venue in ('stocks', 'indices', 'bonds', 'commodities', 'forex') and oldest_time > 365 * 86400000::bigint
     and to_char(timezone('America/New_York', to_timestamp(oldest_time / 1000.0)), 'MM-DD HH24:MI') = '01-01 00:00'
     and to_char(timezone('America/New_York', to_timestamp(oldest_time / 1000.0)), 'Dy') <> 'Mon'
), r as (
  select s.venue, s.symbol, c.source_provider, c.time,
         to_char(timezone('America/New_York', to_timestamp(c.time / 1000.0)), 'Dy HH24') ny_key
    from s
    cross join lateral (
      select time, source_provider from public.market_candles c
       where c.venue = s.venue and c.symbol = s.symbol and c.interval = '1w' and c.time >= s.oldest_time
    ) c
)
select count(distinct symbol) filter (where ny_key like '% 00' and ny_key <> 'Mon 00') series_off_grid,
       count(*) filter (where ny_key like '% 00' and ny_key <> 'Mon 00') rows_off_grid,
       count(*) rows_
  from r;

-- 4. Series first stored before 1971: their off-grid rows by key weekday.
with s as (
  select venue, symbol from public.market_ingestion_state
   where interval = '1w' and venue in ('stocks', 'indices', 'bonds', 'commodities', 'forex') and oldest_time < 365 * 86400000::bigint
), r as (
  select s.venue, s.symbol, c.time,
         to_char(timezone('America/New_York', to_timestamp(c.time / 1000.0)), 'Dy HH24') ny_key
    from s
    cross join lateral (
      select time from public.market_candles c
       where c.venue = s.venue and c.symbol = s.symbol and c.interval = '1w'
         and c.time < 100000000000
    ) c
)
select venue, symbol, ny_key, count(*) rows_,
       to_char(timezone('America/New_York', to_timestamp(min(time) / 1000.0)), 'YYYY-MM-DD') first_key,
       to_char(timezone('America/New_York', to_timestamp(max(time) / 1000.0)), 'YYYY-MM-DD') last_key
  from r where ny_key not in ('Mon 00', 'Mon 01', 'Sun 10', 'Sun 11')
 group by 1, 2, 3 order by 1, 2, 3;

-- 5. A pseudo-random 200 of the stocks first stored on or after 2016-01-04 that are not year-start
--    listings: none should hold an off-grid row (the repair's reset rule leaves them out).
with s as (
  select symbol from public.market_ingestion_state
   where interval = '1w' and venue = 'stocks' and oldest_time >= 1451883600000
     and not (to_char(timezone('America/New_York', to_timestamp(oldest_time / 1000.0)), 'MM-DD HH24:MI') = '01-01 00:00'
              and extract(dow from timezone('America/New_York', to_timestamp(oldest_time / 1000.0))) <> 1)
   order by md5(symbol || '1w') limit 200
), r as (
  select s.symbol, c.time,
         to_char(timezone('America/New_York', to_timestamp(c.time / 1000.0)), 'Dy HH24') ny_key
    from s
    cross join lateral (
      select time from public.market_candles c
       where c.venue = 'stocks' and c.symbol = s.symbol and c.interval = '1w'
    ) c
)
select symbol, ny_key, count(*) rows_,
       min(to_char(timezone('America/New_York', to_timestamp(time / 1000.0)), 'YYYY-MM-DD')) first_key,
       max(to_char(timezone('America/New_York', to_timestamp(time / 1000.0)), 'YYYY-MM-DD')) last_key
  from r where ny_key like '% 00' and ny_key <> 'Mon 00'
 group by 1, 2 order by 1, 2;
