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
  repair_last_attempted_at timestamptz,
  repair_completed_at timestamptz,
  constraint market_candles_period_dedupe_audit_pk primary key (venue, symbol, interval, time)
);

-- `create table if not exists` does not add columns when a previous attempt
-- already created the audit table. Keep replay safe for partially completed
-- deployments as well as clean installs.
alter table public.market_candles_period_dedupe_audit
  add column if not exists repair_last_attempted_at timestamptz;

alter table public.market_candles_period_dedupe_audit
  add column if not exists repair_completed_at timestamptz;

comment on table public.market_candles_period_dedupe_audit is
  'Rows removed by migration 023. survivor_is_canonical = false marks a period whose '
  'kept row is itself non-canonical and therefore needs a provider refetch. '
  'repair_last_attempted_at rotates bounded repair batches past empty or failed periods. '
  'repair_completed_at marks audit periods successfully restated from the provider.';

-- Every deploy that changes any migration replays this file. Once 024's unique index is built a
-- second row for a period cannot be stored, so the dedupe below could only find nothing, and it
-- reads the whole lake.
do $migration$
begin
  if exists (
    select 1
      from pg_catalog.pg_index
     where indexrelid = to_regclass('public.market_candles_calendar_period_unique')
       and indisvalid
  ) then
    return;
  end if;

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
  duplicates as materialized (
    select *
      from ranked
     where period_rows > 1
       and time <> survivor_time
  ), audited as (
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
    on conflict (venue, symbol, interval, time) do update set
      period_open = excluded.period_open,
      open = excluded.open,
      high = excluded.high,
      low = excluded.low,
      close = excluded.close,
      volume = excluded.volume,
      source_provider = excluded.source_provider,
      survivor_time = excluded.survivor_time,
      survivor_is_canonical = excluded.survivor_is_canonical,
      removed_at = now(),
      repair_last_attempted_at = null,
      repair_completed_at = null
    returning venue, symbol, interval, time
  )
  delete from public.market_candles c
   using duplicates d
   where c.venue = d.venue
     and c.symbol = d.symbol
     and c.interval = d.interval
     and c.time = d.time;
end
$migration$;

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
-- 2. Periods still awaiting a successful provider restatement:
--
--    select venue, symbol, interval, period_open,
--           bool_or(repair_completed_at is null and repair_last_attempted_at is null)
--             as has_unattempted_row,
--           min(repair_last_attempted_at) filter (where repair_completed_at is null)
--             as oldest_pending_attempt
--      from public.market_candles_period_dedupe_audit
--     group by venue, symbol, interval, period_open
--    having bool_or(repair_completed_at is null)
--     order by has_unattempted_row desc, oldest_pending_attempt asc nulls first;
