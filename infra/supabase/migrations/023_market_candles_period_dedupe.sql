-- Collapse duplicate weekly/monthly candle rows onto one row per calendar period.
--
-- Yahoo does not return a single bar for the period currently forming. It
-- returns the settled part keyed at the period open *plus* an extra row keyed
-- by `regularMarketTime` -- the live quote clock. Because the primary key is
-- (venue, symbol, interval, time), each poll minted a NEW key and inserted
-- instead of restating. A chart left open on 1W accrued ~360 rows/hour: a
-- production sweep on 2026-08-25 found 440 rows for a single APP week, which
-- displaced real history entirely (a limit of 400 returned two hours of data
-- rather than 400 weeks).
--
-- Ingest now canonicalizes these (services/market-data/src/upstream/stocks.ts,
-- `canonicalizePeriodCandles`). This migration removes the rows already stored.
--
-- Remediation is DELETE-then-refetch rather than an in-place merge, on purpose.
-- Duplicates inside one period are of two kinds with opposite arithmetic:
-- successive snapshots of the same trading day are cumulative (the 440 APP rows
-- climb 168,336 -> 1,172,573; summing them yields 234,927,026, a 200x
-- inflation), while genuinely disjoint days must be added. Rather than encode
-- that in SQL, keep the provider's true period-open row and let the repair
-- script restate it through the canonicalizer:
--   npm --prefix services/market-data run repair-period

begin;

-- Snapshot the rows this migration removes, so remediation is auditable and the
-- repair script knows exactly which periods to restate.
create table if not exists public.market_candles_period_dedupe_audit (
  venue text not null,
  symbol text not null,
  interval text not null,
  time bigint not null,
  period_open bigint not null,
  open double precision not null,
  high double precision not null,
  low double precision not null,
  close double precision not null,
  volume double precision not null,
  source_provider text not null,
  survivor_time bigint not null,
  survivor_is_canonical boolean not null,
  removed_at timestamptz not null default now(),
  constraint market_candles_period_dedupe_audit_pk primary key (venue, symbol, interval, time)
);

comment on table public.market_candles_period_dedupe_audit is
  'Rows removed by migration 023. survivor_is_canonical = false marks a period whose '
  'kept row is itself non-canonical and therefore needs a provider refetch.';

with ranked as (
  select
    venue,
    symbol,
    interval,
    time,
    open, high, low, close, volume, source_provider,
    -- Weeks anchor to UTC Monday, months to the UTC first. Never floor(time/7d):
    -- epoch 0 was a Thursday, so a fixed-width floor buckets weeks on Thursday.
    (extract(epoch from date_trunc(
       case when interval = '1w' then 'week' else 'month' end,
       timezone('UTC', to_timestamp(time / 1000.0))
     )) * 1000)::bigint as period_open,
    min(time) over (
      partition by venue, symbol, interval,
        date_trunc(
          case when interval = '1w' then 'week' else 'month' end,
          timezone('UTC', to_timestamp(time / 1000.0))
        )
    ) as survivor_time,
    count(*) over (
      partition by venue, symbol, interval,
        date_trunc(
          case when interval = '1w' then 'week' else 'month' end,
          timezone('UTC', to_timestamp(time / 1000.0))
        )
    ) as period_rows
  from public.market_candles
  where interval in ('1w', '1M')
),
duplicates as (
  select *
    from ranked
   where period_rows > 1
     and time <> survivor_time
)
insert into public.market_candles_period_dedupe_audit (
  venue, symbol, interval, time, period_open,
  open, high, low, close, volume, source_provider,
  survivor_time, survivor_is_canonical
)
select
  d.venue, d.symbol, d.interval, d.time, d.period_open,
  d.open, d.high, d.low, d.close, d.volume, d.source_provider,
  d.survivor_time,
  -- The kept row should be the provider's period-open bar. Settled weeks sit at
  -- the exchange's own midnight (04:00 UTC under EDT, 05:00 under EST), so allow
  -- the survivor to land anywhere in the period's first calendar day.
  d.survivor_time < d.period_open + 86400000 as survivor_is_canonical
from duplicates d
on conflict (venue, symbol, interval, time) do nothing;

delete from public.market_candles c
 using public.market_candles_period_dedupe_audit a
 where c.venue = a.venue
   and c.symbol = a.symbol
   and c.interval = a.interval
   and c.time = a.time;

commit;

-- Post-conditions, for the operator running this by hand.
--
-- 1. No calendar period may hold more than one row:
--
--    select venue, symbol, interval, count(*)
--      from public.market_candles
--     where interval in ('1w', '1M')
--     group by venue, symbol, interval,
--       date_trunc(case when interval = '1w' then 'week' else 'month' end,
--                  timezone('UTC', to_timestamp(time / 1000.0)))
--    having count(*) > 1;
--
-- 2. Periods whose survivor is itself non-canonical still need a refetch:
--
--    select distinct venue, symbol, interval, period_open
--      from public.market_candles_period_dedupe_audit
--     where not survivor_is_canonical;
