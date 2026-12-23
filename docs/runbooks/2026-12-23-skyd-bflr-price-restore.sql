-- ONE-TIME, POST-DEPLOY. Puts back the prices the stored-basis repair overwrote on 2026-12-22/23:
-- SKYD's from before 2026-10-14 and BFLR's from before 2021-12-28. Approved by the owner on
-- 2026-12-23.
--
-- Run it only after market-data and data-quality run a release with `BASIS_RULE_VERSION = 3`
-- (services/data-quality/src/stored-basis.ts). Under the rule before it, the next walk writes the
-- same wrong prices again.
--
-- What happened:
--   - SKYD fell from 9.27 to 7.06 on 2026-10-14. Alpaca took a spin-off of 2.20 off every price
--     before it (factor 7.07 / 9.27). Yahoo has no such event, and TradingView closes at 9.08 on
--     2026-10-13. The repair took Alpaca's prices: 298 days, 61 weeks and 13 months 24% too low.
--   - Yahoo recorded a 1:100 split of BFLR on 2026-12-18 that did not happen and multiplied its
--     older prices by 100. SIP serves BFLR from 2021-12-28 on; the repair took Yahoo's prices for the
--     days before: 1,110 days, 231 weeks and 53 months.
--
-- What it does, in one transaction: checks that both stocks are in exactly that state, copies their
-- daily, weekly and monthly rows to procharting_internal.reused_ticker_candles, and undoes the two
-- factors. Three bars span a changeover and take their open and extremes from the restored days:
-- SKYD's week of 2026-10-12 and month of October 2026, and BFLR's month of December 2026. SKYD's
-- prices come back within a cent of Yahoo's (Alpaca's lowered ones are rounded), BFLR's exactly.
--
-- 1. Dry run (prints the counts and prices, rolls back):
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q' < docs/runbooks/2026-12-23-skyd-bflr-price-restore.sql
-- 2. Apply (same output, commits):
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q -v apply=1' < docs/runbooks/2026-12-23-skyd-bflr-price-restore.sql
-- A second run stops at the check. Undo: copy the rows of that `reset_at` back.
\set ON_ERROR_STOP on
begin;
set local statement_timeout = '60s';
set local lock_timeout = '3s';
-- The lock every writer of weeks and months takes first (`lockPeriodSeries`).
select count(pg_advisory_xact_lock(hashtextextended(series, 0))) as locked_series
  from unnest(array['["stocks","BFLR","1M"]', '["stocks","BFLR","1w"]',
                    '["stocks","SKYD","1M"]', '["stocks","SKYD","1w"]']) as series;

create temporary table wrong_rows on commit drop as
select candle.symbol, candle.interval, candle.time,
       case candle.symbol when 'SKYD' then 9.27 / 7.07 else 0.01 end as factor
  from public.market_candles as candle
 where candle.venue = 'stocks'
   and ((candle.symbol = 'SKYD' and candle.source_provider = 'alpaca_sip'
         and candle.time < (extract(epoch from case candle.interval
               when '1d' then timestamptz '2026-10-14 00:00Z'
               when '1w' then timestamptz '2026-10-12 00:00Z'
               when '1M' then timestamptz '2026-10-01 00:00Z' end) * 1000)::bigint)
     or (candle.symbol = 'BFLR' and candle.source_provider = 'yahoo'
         and candle.interval in ('1d', '1w', '1M')
         and candle.time < (extract(epoch from timestamptz '2021-12-28 00:00Z') * 1000)::bigint));

-- guard:begin
do $$
declare
  found text;
begin
  select string_agg(symbol || ' ' || interval || ' ' || rows, ', ' order by symbol, interval)
    into found
    from (select symbol, interval, count(*) as rows from wrong_rows group by 1, 2) as counted;
  if found is distinct from
     'BFLR 1M 53, BFLR 1d 1110, BFLR 1w 231, SKYD 1M 13, SKYD 1d 298, SKYD 1w 61' then
    raise exception 'Not the rows this script is for: %', found;
  end if;
  -- A close of every series: the repair before rule 3 rewrites the days first, and the weeks and
  -- months an hour later.
  select string_agg(known.symbol || ' ' || known.interval || ' at ' || coalesce(bar.close::text, '-'),
                    ', ' order by known.symbol, known.interval)
    into found
    from (values ('SKYD', '1d', timestamptz '2025-09-30 13:30Z', 14.43),
                 ('SKYD', '1w', timestamptz '2026-10-05 04:00Z', 6.986),
                 ('SKYD', '1M', timestamptz '2026-09-01 04:00Z', 7.878),
                 ('BFLR', '1d', timestamptz '2021-12-27 14:30Z', 810),
                 ('BFLR', '1w', timestamptz '2021-12-20 05:00Z', 671),
                 ('BFLR', '1M', timestamptz '2021-11-01 04:00Z', 590)
         ) as known (symbol, interval, opened, wrong_close)
    left join public.market_candles as bar
      on bar.venue = 'stocks' and bar.symbol = known.symbol and bar.interval = known.interval
     and bar.time = (extract(epoch from known.opened) * 1000)::bigint
   where bar.close is distinct from known.wrong_close::float8;
  if found is not null then
    raise exception 'Not the wrong prices this script is for: %', found;
  end if;
end $$;
-- guard:end

create schema if not exists procharting_internal;
create table if not exists procharting_internal.reused_ticker_candles (
  like public.market_candles,
  reset_at timestamptz not null default now()
);
with copied as (
  insert into procharting_internal.reused_ticker_candles
  select candle.*, now()
    from public.market_candles as candle
   where candle.venue = 'stocks' and candle.symbol in ('SKYD', 'BFLR')
     and candle.interval in ('1d', '1w', '1M')
  returning 1
)
select 'copied' as step, now() as reset_at, count(*) as candles from copied;

-- Prices to the cent for SKYD, and to Yahoo's two digits more for BFLR. A split moves the volume
-- the other way; a spin-off does not touch it.
with restored as (
  update public.market_candles as candle
     set open = round((candle.open * wrong.factor)::numeric, digits.price),
         high = round((candle.high * wrong.factor)::numeric, digits.price),
         low = round((candle.low * wrong.factor)::numeric, digits.price),
         close = round((candle.close * wrong.factor)::numeric, digits.price),
         volume = case candle.symbol when 'BFLR' then candle.volume * 100 else candle.volume end
    from wrong_rows as wrong
    cross join lateral (select case wrong.symbol when 'SKYD' then 2 else 4 end as price) as digits
   where candle.venue = 'stocks' and candle.symbol = wrong.symbol
     and candle.interval = wrong.interval and candle.time = wrong.time
  returning candle.symbol, candle.interval
)
select 'restored' as step, symbol, interval, count(*) as candles
  from restored group by 2, 3 order by 2, 3;

-- The bars that span a changeover: the restored days give the open and the extremes, the bar keeps
-- its close. BFLR left its exchange on 2026-12-07 and the lake has no trade from then to 2026-12-21,
-- so the low its month has from Yahoo stands.
with spans (symbol, interval, first_day, end_day) as (
  values ('SKYD', '1w', timestamptz '2026-10-12 00:00Z', timestamptz '2026-10-19 00:00Z'),
         ('SKYD', '1M', timestamptz '2026-10-01 00:00Z', timestamptz '2026-11-01 00:00Z'),
         ('BFLR', '1M', timestamptz '2026-12-01 00:00Z', timestamptz '2027-01-01 00:00Z')
), folded as (
  select spans.*, (array_agg(day.open order by day.time))[1] as open,
         max(day.high) as high, min(day.low) as low
    from spans
    join public.market_candles as day
      on day.venue = 'stocks' and day.symbol = spans.symbol and day.interval = '1d'
     and day.time >= (extract(epoch from spans.first_day) * 1000)::bigint
     and day.time < (extract(epoch from spans.end_day) * 1000)::bigint
   group by spans.symbol, spans.interval, spans.first_day, spans.end_day
), rebuilt as (
  update public.market_candles as bar
     set open = folded.open,
         high = greatest(folded.high, bar.close),
         low = case bar.symbol when 'BFLR' then least(folded.low, bar.low) else folded.low end
    from folded
   where bar.venue = 'stocks' and bar.symbol = folded.symbol and bar.interval = folded.interval
     and bar.time >= (extract(epoch from folded.first_day) * 1000)::bigint
     and bar.time < (extract(epoch from folded.end_day) * 1000)::bigint
  returning bar.symbol, bar.interval, bar.time, bar.open, bar.high, bar.low, bar.close
)
select 'rebuilt' as step, symbol, interval,
       to_char(to_timestamp(time / 1000.0) at time zone 'UTC', 'YYYY-MM-DD') as bar,
       open, high, low, close
  from rebuilt order by 2, 3;

-- Every step from one bar's close to the next one's open larger than 1.5 times, and the known days.
select 'steps over 1.5x' as step, symbol, interval,
       to_char(to_timestamp(time / 1000.0) at time zone 'UTC', 'YYYY-MM-DD') as bar,
       round((open / previous_close)::numeric, 3) as step_size
  from (select symbol, interval, time, open,
               lag(close) over (partition by symbol, interval order by time) as previous_close
          from public.market_candles
         where venue = 'stocks' and symbol in ('SKYD', 'BFLR') and interval in ('1d', '1w', '1M')
       ) as bars
 where greatest(open / previous_close, previous_close / open) > 1.5
 order by 2, 3, 4;
select 'known days' as step, symbol,
       to_char(to_timestamp(time / 1000.0) at time zone 'UTC', 'YYYY-MM-DD') as day,
       open, high, low, close, volume, source_provider
  from public.market_candles
 where venue = 'stocks' and interval = '1d'
   and ((symbol = 'SKYD' and time in (1759239000000, 1791898200000, 1791984600000))
     or (symbol = 'BFLR' and time in (1640615400000, 1640701800000)))
 order by 2, 3;

\if :{?apply}
commit;
\else
rollback;
\endif
