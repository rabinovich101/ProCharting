-- READ-ONLY count of the NYSE stocks whose daily bar holds only part of the trading on five days of 2021 and
-- 2022. See "Days Alpaca completed later" in docs/architecture/market-data-lake.md.
--
--   ssh -o BatchMode=yes procharts 'docker exec -i supabase-db psql -U postgres -d postgres -X -q -f -' \
--     < docs/runbooks/nyse-short-days-census.sql
--
-- It stops at once during US market hours and the nightly sweep (21:30 to 00:10 UTC). Every candle is read by
-- primary key, about 60 of each stock. That took 15 seconds with the blocks in memory. From the disk expect
-- two minutes.
--
-- Part 1, one line per day, for the stocks the directory lists on the NYSE. Beside each of the five days stands
-- a normal one of the same or the next week, to show how many thin stocks have a quiet day anyway.
--   stocks           stocks with a daily bar from Alpaca
--   under_half       bars with under half the median volume of the days up to nine days away
--   prints_only      those of them that never left the span from open to close
--   week_holds_more  stocks whose week from Alpaca holds over 5% more shares than its days: Alpaca has
--                    completed the day, and the lake still has the old one
-- On 2026-12-25, before 2026-12-25-nyse-short-days-reread.sql:
--     2021-04-19  short   1890 stocks  1762 under half  1754 prints only  1726 weeks hold more
--     2021-04-21  normal  1893           49               10
--     2021-10-25  short   1956         1698             1614                 2
--     2021-10-27  normal  1957           54               10
--     2022-01-20  normal  1984           56               16
--     2022-01-24  short   1984         1071               64              1413 (the week of both days)
--     2022-01-26  short   1984          110               19              1413
--     2022-01-28  normal  1985           73               16
--     2022-03-08  short   1991         1857             1768              1495
--     2022-03-10  normal  1991          117               27
-- On 2026-12-26 at 18:17 UTC, after it. The normal days have the same under_half and prints_only as before. Each day
-- has 3 to 6 stocks fewer, because some with a spin-off or stock dividend have Yahoo's bars now:
--     2021-04-19  short   1886 stocks    60 under half    24 prints only     1 weeks hold more
--     2021-10-25  short   1953           76               25                 0
--     2022-01-24  short   1981           28               15                 1
--     2022-01-26  short   1981           41               17                 1
--     2022-03-08  short   1988          372              293                 2
-- A comparison with Yahoo's volume counted 7,396 short bars of 1,988 stocks on 2026-12-25, on every exchange: some
-- of the stocks have left the NYSE since, and the milder cases of 2022-01-26 are not under half.
--
-- Part 2: how many of the walks that script restarts have not come to the five days yet. The 204 stocks of its
-- own list are not on the NYSE today and are in neither part.
\set ON_ERROR_STOP on
\pset pager off
set default_transaction_read_only = on;
set statement_timeout = '300s';
set lock_timeout = '3s';
set enable_seqscan = off;
set enable_hashjoin = off;
set enable_mergejoin = off;

select (extract(isodow from now() at time zone 'America/New_York') < 6
        and (now() at time zone 'America/New_York')::time between '09:30' and '16:00')
    or (now() at time zone 'UTC')::time not between '00:10' and '21:30' as is_busy \gset
\if :is_busy
\echo 'Not now: US market hours or the nightly sweep. Nothing was read.'
\quit
\endif

\echo '1. Daily bars of NYSE stocks'
with days (day, kind) as (values
  ('2021-04-19'::date, 'short'), ('2021-04-21', 'normal'), ('2021-10-25', 'short'), ('2021-10-27', 'normal'),
  ('2022-01-20', 'normal'), ('2022-01-24', 'short'), ('2022-01-26', 'short'), ('2022-01-28', 'normal'),
  ('2022-03-08', 'short'), ('2022-03-10', 'normal')
), spans (first_time, last_time) as (
  select extract(epoch from first)::bigint * 1000, extract(epoch from last)::bigint * 1000
    from (values ('2021-04-10'::timestamptz, '2021-05-01'::timestamptz), ('2021-10-16', '2021-11-06'),
                 ('2022-01-11', '2022-02-07'), ('2022-02-27', '2022-03-20')) as span(first, last)
)
select judged.day, judged.kind, count(*) as stocks,
       count(*) filter (where volume < usual / 2) as under_half,
       count(*) filter (where volume < usual / 2 and high <= greatest(open, close)
         and low >= least(open, close)) as prints_only,
       case kind when 'short'
         then count(*) filter (where days_volume < week_volume * 0.95) end as week_holds_more
  from public.symbol_directory as stock
 cross join lateral (
   with bars as materialized (
     select candle.*, (to_timestamp(candle.time / 1000) at time zone 'America/New_York')::date as day
       from spans
      cross join lateral (
        select time, open, high, low, close, volume, source_provider = 'alpaca_sip' as is_sip
          from public.market_candles
         where venue = 'stocks' and symbol = stock.symbol and interval = '1d'
           and time >= spans.first_time and time < spans.last_time) as candle
   )
   select bar.*, days.kind,
          (select percentile_cont(0.5) within group (order by near.volume) from bars as near
            where near.is_sip and abs(near.day - bar.day) between 1 and 9
              and near.day not in (select short.day from days as short where short.kind = 'short')) as usual,
          (select case when bool_and(near.is_sip) then sum(near.volume) end from bars as near
            where date_trunc('week', near.day) = date_trunc('week', bar.day)) as days_volume,
          -- A week is keyed at New York midnight of its Monday.
          (select week.volume from public.market_candles as week
            where week.venue = 'stocks' and week.symbol = stock.symbol and week.interval = '1w'
              and week.source_provider = 'alpaca_sip'
              and week.time = extract(epoch from date_trunc('week', bar.day)::timestamp
                    at time zone 'America/New_York')::bigint * 1000) as week_volume
     from bars as bar
     join days on days.day = bar.day
    where bar.is_sip
 ) as judged
 where stock.exchange = 'NYSE'
 group by judged.day, judged.kind order by judged.day;

\echo '2. History walks of the NYSE stocks whose daily series reaches back to 2022-03-08'
select job.interval, count(*) as walks,
       count(*) filter (where case job.interval when '1d'
         then job.cursor is null or job.cursor >= 1646784000000
         -- A step that failed keeps its place at the top and gets a new time.
         else job.next_check_at = to_timestamp(0)
           or job.cursor is null and job.status in ('unresolved', 'unavailable') end) as not_there_yet,
       max(job.checked_at)::timestamp(0) as last_step
  from public.data_quality_jobs as job
  join public.symbol_directory as listed on listed.symbol = job.symbol and listed.exchange = 'NYSE'
  join public.market_ingestion_state as series
    on series.venue = 'stocks' and series.symbol = job.symbol and series.interval = '1d'
   and series.oldest_time < 1646784000000
 where job.venue = 'stocks' and job.mode = 'history' and job.interval in ('1d', '1w', '1M')
 group by job.interval order by job.interval;
