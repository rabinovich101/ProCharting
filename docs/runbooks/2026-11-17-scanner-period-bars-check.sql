-- READ-ONLY. The check after 2026-11-17-scanner-period-bars-requeue.sql, once the scanner queue
-- has drained. It applies the reader's period-bar rule (`periodBarsPredateDaily` in
-- services/scanner/src/listing-inception.ts) in SQL: each series' first weekly and monthly bars
-- with volume before its first stored daily candle, the bar's key moved one day on and the daily
-- candle's 12 hours on, then weeks (Monday) and months compared in New York's calendar.
--
-- 1. FROMLISTING of the 1d rows with a verified history start. On 2026-11-17, before the release:
--    3,190 at 1.
-- 2. Rows still at 1 that the rule flags: 0 expected. Before the release it returned 169. One
--    primary-key probe for the first daily candle and two for the period bars per series, about
--    3,000 series: minutes on a cold cache.
-- 3. The named rows: SGTSF, PXSTF, MBAY, IHRPF, EMETD, SPQS, PNXPF, HYPAF, JXADF and SHLFF move to
--    0; AAPL, ^KS11 and BTC-USD stay at 1.
--
--   ssh procharts 'docker exec -i supabase-db psql -U postgres -d postgres -X' < docs/runbooks/2026-11-17-scanner-period-bars-check.sql
\set ON_ERROR_STOP on
set default_transaction_read_only = on;
set statement_timeout = '600s';

-- verified:begin
select metrics.venue, metrics.values ->> 'FROMLISTING' as from_listing, count(*) as rows
  from public.scanner_metrics as metrics
  join public.market_ingestion_state as state
    on state.venue = metrics.venue
   and state.symbol = metrics.symbol
   and state.interval = '1d'
 where metrics.venue in ('stocks', 'indices')
   and metrics.interval = '1d'
   and state.history_start_time is not null
 group by 1, 2
 order by 1, 2;
-- verified:end

-- flagged:begin
with candidates as (
  select metrics.venue, metrics.symbol
    from public.scanner_metrics as metrics
    join public.market_ingestion_state as state
      on state.venue = metrics.venue
     and state.symbol = metrics.symbol
     and state.interval = '1d'
   where metrics.venue in ('stocks', 'indices')
     and metrics.interval = '1d'
     and (metrics.values ->> 'FROMLISTING')::float8 = 1
     and state.history_start_time is not null
),
starts as (
  select candidates.venue, candidates.symbol, first_daily.time as first_daily
    from candidates
    cross join lateral (
      select candle.time
        from public.market_candles as candle
       where candle.venue = candidates.venue
         and candle.symbol = candidates.symbol
         and candle.interval = '1d'
       order by candle.time
       limit 1
    ) as first_daily
),
period_bars as (
  select starts.*,
         (select min(candle.time)
            from public.market_candles as candle
           where candle.venue = starts.venue and candle.symbol = starts.symbol
             and candle.interval = '1w' and candle.time < starts.first_daily
             and candle.volume > 0) as week_time,
         (select min(candle.time)
            from public.market_candles as candle
           where candle.venue = starts.venue and candle.symbol = starts.symbol
             and candle.interval = '1M' and candle.time < starts.first_daily
             and candle.volume > 0) as month_time,
         to_timestamp((starts.first_daily + 43200000) / 1000.0) at time zone 'America/New_York'
           as daily_date
    from starts
)
select venue, count(*) as still_at_one, array_agg(symbol order by symbol) as symbols
  from period_bars
 where date_trunc('week', to_timestamp((week_time + 86400000) / 1000.0) at time zone 'America/New_York')
         < date_trunc('week', daily_date)
    or date_trunc('month', to_timestamp((month_time + 86400000) / 1000.0) at time zone 'America/New_York')
         < date_trunc('month', daily_date)
 group by venue
 order by venue;
-- flagged:end

-- named:begin
select metrics.venue, metrics.symbol, metrics.values ->> 'FROMLISTING' as from_listing,
       metrics.values ? 'High.All' as has_all_time_levels, metrics.updated_at
  from public.scanner_metrics as metrics
 where metrics.interval = '1d'
   and (metrics.venue, metrics.symbol) in (
     ('stocks', 'SGTSF'), ('stocks', 'PXSTF'), ('stocks', 'MBAY'), ('stocks', 'IHRPF'),
     ('stocks', 'EMETD'), ('stocks', 'SPQS'), ('stocks', 'PNXPF'), ('stocks', 'HYPAF'),
     ('stocks', 'JXADF'), ('stocks', 'SHLFF'), ('stocks', 'AAPL'), ('indices', '^KS11'),
     ('stocks', 'BTC-USD'))
 order by metrics.venue, metrics.symbol;
-- named:end
