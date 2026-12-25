-- OWNER-APPROVED ONLY. Deletes one stock symbol's stored candles so the lake stores the series the
-- providers serve under that ticker today.
--
-- Found by: an open `stored_basis_unrepaired` issue (docs/runbooks/data-quality.md, "Stored
-- basis"). The issue closes by itself on the next probe after the refill.
--
-- When: a ticker passed to another company. Yahoo, Alpaca (its `asof` mapping, from the day after
-- the change) and TradingView then serve the new holder's whole price history under the ticker,
-- and the lake still holds the previous company's rows. SUPN on 2026-10-27: Indivior became
-- "Supernus, Inc." and took the ticker, and the lake kept Supernus Pharmaceuticals' bars up to
-- 2026-10-26 (close 40.77 where the providers serve 34.56).
--
-- Why a delete and not a repair: `repair-candle-adjustments` rewrites only keys SIP still serves,
-- a Yahoo row never replaces a stored SIP row, and nothing removes a row no provider serves any
-- more (the previous company's sessions before the new holder's first trade).
--
-- Not for a split or another adjustment (rows keep their keys: `repair-candle-adjustments`, or the
-- audit's history walk), and not for a delisted symbol (the stored rows are the only copy). The
-- script refuses a series whose newest daily bar is older than 10 days.
--
-- It copies every deleted candle to procharting_internal.reused_ticker_candles, then deletes the
-- symbol's rows in market_candles, market_fetch_windows and market_ingestion_state for the venues
-- `stocks` and `stocks_extended`, and restarts its audit jobs with two days of priority. The
-- candle triggers queue the scanner rows. Fundamentals, alerts and drawings are not touched.
--
-- Run it when no Deploy VM run is in flight: a deploy replaces the lake container and ends step 4's
-- exec. `backfill` resumes from market_ingestion_state, so run step 4 again if it was cut.
--
-- 1. Check the providers serve the new holder (Yahoo's name and first trade for the ticker):
--      curl -s -A 'Mozilla/5.0 (compatible; ProChartingMarketData/1.0)' \
--        'https://query2.finance.yahoo.com/v8/finance/chart/SUPN?interval=1d&range=5d' \
--        | grep -oE '"(longName|firstTradeDate)":[^,]*'
-- 2. Dry run (prints the counts, rolls back):
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q -v symbol=SUPN' < docs/runbooks/reused-ticker-series-reset.sql
-- 3. Apply (same counts, commits):
--      ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -q -v symbol=SUPN -v apply=1' < docs/runbooks/reused-ticker-series-reset.sql
-- 4. Refill the daily, weekly and monthly history at once (the audit's walk would take weeks;
--    1d first, because settled weeks and months are built from the lake's daily bars):
--      ssh procharts 'docker exec "$(docker ps -q --filter label=com.docker.compose.service=market-data --filter label=com.docker.compose.oneoff=False)" node dist/services/market-data/src/backfill.js --symbols=SUPN --intervals=1d,1w,1M'
--    Intraday series refill when a chart or their audit job next reads them.
-- 5. Check a session before the change against the providers:
--      curl -s 'https://tradingvoo.com/api/stocks?symbol=SUPN&interval=1d&limit=1000' | grep -o '\[1793021400000[^]]*\]'
--    SUPN 2026-10-26 reads 34.47, 34.65, 33.99, 34.56 (it read 40.72, 40.87, 39.575, 40.77 before).
\set ON_ERROR_STOP on
-- Only `-v apply=1` commits. `:{?apply}` alone is true for any value, `apply=0` included.
\if :{?apply}
  select :'apply' = '1' as is_apply_confirmed \gset
\else
  \set is_apply_confirmed false
\endif
\if :{?symbol}
\else
  \echo 'Pass the ticker: -v symbol=SUPN'
  \quit
\endif
begin;
set local statement_timeout = '120s';
set local lock_timeout = '3s';
select set_config('procharts.reset_symbol', :'symbol', true) as symbol;

-- guard:begin
do $$
declare
  reset_symbol text := current_setting('procharts.reset_symbol');
  newest_daily bigint;
begin
  if reset_symbol !~ '^[A-Z]{1,5}(\.[A-Z])?$' then
    raise exception 'Not a US stock ticker: %', reset_symbol;
  end if;
  select max(time) into newest_daily
    from public.market_candles
   where venue = 'stocks' and symbol = reset_symbol and interval = '1d';
  if newest_daily is null then
    raise exception 'No stored daily candles for %', reset_symbol;
  end if;
  if newest_daily < (extract(epoch from now()) * 1000)::bigint - 10 * 86400000::bigint then
    raise exception 'The newest daily bar of % is older than 10 days: the providers may not serve it any more, and these rows would be the only copy', reset_symbol;
  end if;
end $$;
-- guard:end

-- stored:begin
select 'stored' as step, venue, interval, source_provider, count(*) as candles,
       to_char(to_timestamp(min(time) / 1000.0) at time zone 'UTC', 'YYYY-MM-DD') as first_day,
       to_char(to_timestamp(max(time) / 1000.0) at time zone 'UTC', 'YYYY-MM-DD') as last_day
  from public.market_candles
 where venue in ('stocks', 'stocks_extended') and symbol = current_setting('procharts.reset_symbol')
 group by venue, interval, source_provider
 order by venue, interval, source_provider;
-- stored:end

-- backup:begin
create schema if not exists procharting_internal;
create table if not exists procharting_internal.reused_ticker_candles (
  like public.market_candles,
  reset_at timestamptz not null default now()
);
with copied as (
  insert into procharting_internal.reused_ticker_candles
  select candle.*, now()
    from public.market_candles as candle
   where candle.venue in ('stocks', 'stocks_extended')
     and candle.symbol = current_setting('procharts.reset_symbol')
  returning 1
)
select 'copied' as step, count(*) as candles from copied;
-- backup:end

-- delete:begin
with deleted as (
  delete from public.market_candles
   where venue in ('stocks', 'stocks_extended')
     and symbol = current_setting('procharts.reset_symbol')
  returning 1
)
select 'deleted candles' as step, count(*) as candles from deleted;

with deleted as (
  delete from public.market_fetch_windows
   where venue in ('stocks', 'stocks_extended')
     and symbol = current_setting('procharts.reset_symbol')
  returning 1
)
select 'deleted fetch windows' as step, count(*) as receipts from deleted;

-- The row holds the previous company's bounds, first trade and verified history start. No row is
-- no series, until the first write creates one.
with deleted as (
  delete from public.market_ingestion_state
   where venue in ('stocks', 'stocks_extended')
     and symbol = current_setting('procharts.reset_symbol')
  returning 1
)
select 'deleted ingestion state' as step, count(*) as series from deleted;
-- delete:end

-- restart:begin
with restarted as (
  update public.data_quality_jobs as job
     set cursor = null,
         attempts = 0,
         next_check_at = now(),
         priority_until = now() + interval '2 days'
   where job.venue in ('stocks', 'stocks_extended')
     and job.symbol = current_setting('procharts.reset_symbol')
     and (job.locked_until is null or job.locked_until <= now())
  returning job.mode
)
select 'restarted audit jobs' as step, mode, count(*) as jobs from restarted group by 1, 2 order by 2;

select 'audit jobs held by a worker, rerun later' as step, count(*) as jobs
  from public.data_quality_jobs as job
 where job.venue in ('stocks', 'stocks_extended')
   and job.symbol = current_setting('procharts.reset_symbol')
   and job.locked_until > now();
-- restart:end

\if :is_apply_confirmed
commit;
\else
rollback;
\endif
