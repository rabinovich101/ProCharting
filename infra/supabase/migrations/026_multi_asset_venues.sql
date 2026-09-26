-- Admit forex, commodities and government bonds into the candle lake.
--
-- Apply BEFORE deploying the market-data build that writes these venues: the
-- existing CHECK would reject every new row until this lands.
--
-- Two things change. First the venue allow-lists widen from the original
-- stocks/indices scope. Second, and less obvious, the OHLC positivity rule
-- becomes venue-scoped: it is a true invariant for equities and FX but a false
-- one for the classes being added. WTI crude settled at -$37.63 on 2020-04-20
-- (CL=F low -40.32), and short-dated Treasury yields printed zero and briefly
-- negative in March 2020 (^IRX). Those are real prints that a chart must show,
-- and Yahoo still serves them: YAHOO_MAX_LOOKBACK_MS leaves 1d/1w/1M uncapped,
-- so ordinary backfill paging reaches them.
--
-- Finiteness (market_candles_ohlcv_finite), nonnegative volume, and the
-- high/low envelope are all untouched and still apply to every venue -- only
-- the sign rule is relaxed, and only where a negative number is real data.

begin;

-- Every deploy that changes any migration replays this file, so a constraint that already has its
-- definition below is kept. Re-adding one takes an ACCESS EXCLUSIVE lock that this transaction
-- holds through the whole-lake validation scan, and that stops every candle read and write.
do $migration$
begin
  -- Widen the venue allow-lists (006_market_data_candles.sql, 018_market_candle_revisions.sql).
  if not exists (
    select 1
      from pg_catalog.pg_constraint
     where conrelid = 'public.market_candles'::regclass
       and conname = 'market_candles_venue'
       and pg_catalog.pg_get_constraintdef(oid) like '%bonds%'
  ) then
    alter table public.market_candles drop constraint if exists market_candles_venue;
    alter table public.market_candles
      add constraint market_candles_venue
      check (venue in ('stocks', 'indices', 'forex', 'commodities', 'bonds')) not valid;
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_constraint
     where conrelid = 'public.market_candle_revisions'::regclass
       and conname = 'market_candle_revisions_venue'
       and pg_catalog.pg_get_constraintdef(oid) like '%bonds%'
  ) then
    alter table public.market_candle_revisions drop constraint if exists market_candle_revisions_venue;
    alter table public.market_candle_revisions
      add constraint market_candle_revisions_venue
      check (venue in ('stocks', 'indices', 'forex', 'commodities', 'bonds')) not valid;
  end if;

  -- Venue-scope the positivity rule (013_market_candles_integrity.sql:130).
  if not exists (
    select 1
      from pg_catalog.pg_constraint
     where conrelid = 'public.market_candles'::regclass
       and conname = 'market_candles_ohlc_positive'
       and pg_catalog.pg_get_constraintdef(oid) like '%commodities%'
  ) then
    alter table public.market_candles drop constraint if exists market_candles_ohlc_positive;
    alter table public.market_candles
      add constraint market_candles_ohlc_positive
      check (
        venue in ('commodities', 'bonds')
        or (open > 0 and high > 0 and low > 0 and close > 0)
      ) not valid;
  end if;
end
$migration$;

-- NOT VALID above keeps the ACCESS EXCLUSIVE window to a catalog update; the
-- scan below runs under SHARE UPDATE EXCLUSIVE. Same split 013 uses.
alter table public.market_candles
  validate constraint market_candles_venue,
  validate constraint market_candles_ohlc_positive;

alter table public.market_candle_revisions
  validate constraint market_candle_revisions_venue;

-- The scanner is a US-equity screener: its universe comes from symbol_directory
-- (markets: ['america'], types stock/fund/dr) and it ranks on fundamentals that do not exist
-- for a currency pair or a futures contract. Its work queue says so in
-- scanner_refresh_queue_venue, and that constraint is worth keeping honest -- so the enqueue
-- triggers are narrowed to the venues the scanner actually serves rather than the queue being
-- widened to venues no worker can snapshot. Without this, every insert of a forex, commodity or
-- bond candle fails on the queue's CHECK, because these fire on writes to market_candles.
create or replace function public.enqueue_scanner_refresh_from_new_rows()
returns trigger
language plpgsql
as $$
begin
  insert into public.scanner_refresh_queue (venue, symbol, interval, enqueued_at)
  select venue, symbol, interval, clock_timestamp()
    from new_rows
   where venue in ('stocks', 'indices')
   group by venue, symbol, interval
  on conflict (venue, symbol, interval) do update set
    enqueued_at = excluded.enqueued_at,
    -- A fresh candle makes an earlier failure worth retrying immediately.
    locked_until = null,
    attempts = 0;
  return null;
end;
$$;

create or replace function public.enqueue_scanner_refresh_from_old_rows()
returns trigger
language plpgsql
as $$
begin
  insert into public.scanner_refresh_queue (venue, symbol, interval, enqueued_at)
  select venue, symbol, interval, clock_timestamp()
    from old_rows
   where venue in ('stocks', 'indices')
   group by venue, symbol, interval
  on conflict (venue, symbol, interval) do update set
    enqueued_at = excluded.enqueued_at,
    locked_until = null,
    attempts = 0;
  return null;
end;
$$;

commit;
