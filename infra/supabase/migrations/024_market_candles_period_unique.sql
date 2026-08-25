-- Make "one row per calendar period" a schema guarantee for 1w/1M.
--
-- ORDERING REQUIREMENT: apply only AFTER 023 has run and reports zero remaining
-- duplicates, and after the canonicalizing service build is deployed. This index
-- converts a silent data defect into a hard insert failure, which is the point,
-- but it is only safe once ingest is known to produce canonical keys.
--
-- Two code-side preconditions back this constraint; do not apply it on a
-- deployment missing either:
--
--   1. `canonicalizePeriodCandles` (services/market-data/src/upstream/stocks.ts)
--      collapses Yahoo's forming-period rows before persistence, so a poll can
--      no longer mint a fresh key for a period that already has a row.
--   2. `upsertCandles` (services/market-data/src/db.ts) drops stale in-period
--      rows before inserting. A period's key legitimately moves -- the first
--      poll of a week can see only the forming row, and a later poll adds the
--      settled period-open bar ahead of it -- and without that cleanup the moved
--      bar would collide with its own predecessor here.
--
-- The expression is index-legal because to_timestamp(double), timezone(text,
-- timestamptz) and date_trunc(text, timestamp) are all IMMUTABLE. Weeks anchor
-- to UTC Monday and months to the UTC first; a fixed-width floor(time/7d) would
-- anchor weeks on Thursday, since epoch 0 was a Thursday.

create unique index if not exists market_candles_calendar_period_unique
  on public.market_candles (
    venue,
    symbol,
    interval,
    (date_trunc(
       case when interval = '1w' then 'week' else 'month' end,
       timezone('UTC', to_timestamp(time / 1000.0))
     ))
  )
  where interval in ('1w', '1M');

comment on index public.market_candles_calendar_period_unique is
  'One candle row per calendar week/month. Guards against provider rows keyed by '
  'live quote time (regularMarketTime) rather than the period open.';
