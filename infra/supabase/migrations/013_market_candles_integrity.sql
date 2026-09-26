-- Preserve malformed OHLCV rows before enforcing the serving-table invariants.
-- Quarantine rows are an audit trail: a successful provider repair marks them
-- resolved but never deletes or overwrites the originally stored values.

begin;

create table if not exists public.market_candles_quarantine (
  venue text not null,
  symbol text not null,
  interval text not null,
  time bigint not null,
  open double precision not null,
  high double precision not null,
  low double precision not null,
  close double precision not null,
  volume double precision not null,
  ingested_at timestamptz not null,
  quarantine_reason text not null,
  quarantined_at timestamptz not null default now(),
  repair_attempts integer not null default 0,
  last_repair_attempt_at timestamptz,
  last_repair_provider text,
  last_repair_error text,
  repaired_at timestamptz,
  constraint market_candles_quarantine_pk primary key (venue, symbol, interval, time),
  constraint market_candles_quarantine_repair_attempts_nonnegative
    check (repair_attempts >= 0)
);

comment on table public.market_candles_quarantine is
  'Durable audit trail of invalid market_candles rows removed before integrity constraints were installed.';
comment on column public.market_candles_quarantine.quarantine_reason is
  'Semicolon-separated integrity rules violated by the original stored row.';
comment on column public.market_candles_quarantine.repaired_at is
  'Set only after an exact, valid provider bar has been restored to market_candles.';

alter table public.market_candles_quarantine enable row level security;

revoke all on public.market_candles_quarantine from public;
revoke all on public.market_candles_quarantine from anon;
revoke all on public.market_candles_quarantine from authenticated;

grant select, insert, update on public.market_candles_quarantine to service_role;

-- Every deploy that changes any migration replays this file. Once the four checks below are
-- validated no stored row can break them, so the scan could only find nothing, and it reads the
-- whole lake: on 2026-09-26 it held a deploy past its 30-minute limit. Its positivity test is also
-- stricter than the venue-scoped rule 026 installs, so a replay would delete real negative
-- commodity and bond prints.
do $migration$
begin
  if (
    select count(*)
      from pg_catalog.pg_constraint
     where conrelid = 'public.market_candles'::regclass
       and conname in (
         'market_candles_ohlcv_finite',
         'market_candles_ohlc_positive',
         'market_candles_volume_nonnegative',
         'market_candles_high_low_envelope'
       )
       and convalidated
  ) = 4 then
    return;
  end if;

  -- A data-modifying CTE runs to completion even when its RETURNING rows are not
  -- consumed. Both branches share the same materialized invalid-row snapshot, so
  -- every row is copied before the statement can commit its matching delete.
  with invalid_candles as materialized (
    select candle.*,
           concat_ws(
             '; ',
             case when not (
               candle.open > '-Infinity'::double precision and candle.open < 'Infinity'::double precision and
               candle.high > '-Infinity'::double precision and candle.high < 'Infinity'::double precision and
               candle.low > '-Infinity'::double precision and candle.low < 'Infinity'::double precision and
               candle.close > '-Infinity'::double precision and candle.close < 'Infinity'::double precision and
               candle.volume > '-Infinity'::double precision and candle.volume < 'Infinity'::double precision
             ) then 'OHLCV contains a non-finite value' end,
             case when not (
               candle.open > 0 and candle.high > 0 and candle.low > 0 and candle.close > 0
             ) then 'OHLC values must be greater than zero' end,
             case when not (candle.volume >= 0) then 'volume must be nonnegative' end,
             case when not (
               candle.high >= candle.open and candle.high >= candle.close and
               candle.low <= candle.open and candle.low <= candle.close
             ) then 'high and low must envelope open and close' end
           ) as quarantine_reason
      from public.market_candles as candle
     where not (
       candle.open > '-Infinity'::double precision and candle.open < 'Infinity'::double precision and
       candle.high > '-Infinity'::double precision and candle.high < 'Infinity'::double precision and
       candle.low > '-Infinity'::double precision and candle.low < 'Infinity'::double precision and
       candle.close > '-Infinity'::double precision and candle.close < 'Infinity'::double precision and
       candle.volume > '-Infinity'::double precision and candle.volume < 'Infinity'::double precision and
       candle.open > 0 and candle.high > 0 and candle.low > 0 and candle.close > 0 and
       candle.volume >= 0 and
       candle.high >= candle.open and candle.high >= candle.close and
       candle.low <= candle.open and candle.low <= candle.close
     )
  ), quarantine_write as (
    insert into public.market_candles_quarantine (
      venue, symbol, interval, time, open, high, low, close, volume,
      ingested_at, quarantine_reason
    )
    select venue, symbol, interval, time, open, high, low, close, volume,
           ingested_at, quarantine_reason
      from invalid_candles
    on conflict (venue, symbol, interval, time) do nothing
    returning venue, symbol, interval, time
  )
  delete from public.market_candles as candle
   using invalid_candles as invalid
   where candle.venue = invalid.venue
     and candle.symbol = invalid.symbol
     and candle.interval = invalid.interval
     and candle.time = invalid.time;
end
$migration$;

-- NOT VALID avoids four immediate table scans. New writes are still checked;
-- the combined VALIDATE command then verifies existing rows in one table pass.
do $migration$
begin
  if not exists (
    select 1
      from pg_catalog.pg_constraint
     where conrelid = 'public.market_candles'::regclass
       and conname = 'market_candles_ohlcv_finite'
  ) then
    alter table public.market_candles
      add constraint market_candles_ohlcv_finite
      check (
        open > '-Infinity'::double precision and open < 'Infinity'::double precision and
        high > '-Infinity'::double precision and high < 'Infinity'::double precision and
        low > '-Infinity'::double precision and low < 'Infinity'::double precision and
        close > '-Infinity'::double precision and close < 'Infinity'::double precision and
        volume > '-Infinity'::double precision and volume < 'Infinity'::double precision
      ) not valid;
  end if;
end
$migration$;

do $migration$
begin
  if not exists (
    select 1
      from pg_catalog.pg_constraint
     where conrelid = 'public.market_candles'::regclass
       and conname = 'market_candles_ohlc_positive'
  ) then
    alter table public.market_candles
      add constraint market_candles_ohlc_positive
      check (open > 0 and high > 0 and low > 0 and close > 0) not valid;
  end if;
end
$migration$;

do $migration$
begin
  if not exists (
    select 1
      from pg_catalog.pg_constraint
     where conrelid = 'public.market_candles'::regclass
       and conname = 'market_candles_volume_nonnegative'
  ) then
    alter table public.market_candles
      add constraint market_candles_volume_nonnegative
      check (volume >= 0) not valid;
  end if;
end
$migration$;

do $migration$
begin
  if not exists (
    select 1
      from pg_catalog.pg_constraint
     where conrelid = 'public.market_candles'::regclass
       and conname = 'market_candles_high_low_envelope'
  ) then
    alter table public.market_candles
      add constraint market_candles_high_low_envelope
      check (
        high >= open and high >= close and
        low <= open and low <= close
      ) not valid;
  end if;
end
$migration$;

alter table public.market_candles
  validate constraint market_candles_ohlcv_finite,
  validate constraint market_candles_ohlc_positive,
  validate constraint market_candles_volume_nonnegative,
  validate constraint market_candles_high_low_envelope;

commit;
