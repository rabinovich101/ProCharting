-- Market data lake: every OHLCV candle the market-data service has collected.
-- The service connects to Postgres directly; API roles stay locked out.

create table if not exists public.market_candles (
  venue text not null,
  symbol text not null,
  interval text not null,
  time bigint not null,
  open double precision not null,
  high double precision not null,
  low double precision not null,
  close double precision not null,
  volume double precision not null default 0,
  ingested_at timestamptz not null default now(),
  constraint market_candles_pk primary key (venue, symbol, interval, time),
  -- Stocks scope only for now; crypto venues keep flowing through the existing
  -- proxy routes. Add crypto venues here when the lake takes them over.
  constraint market_candles_venue check (venue in ('stocks', 'indices')),
  constraint market_candles_interval check (
    interval in ('1m', '5m', '15m', '30m', '1h', '4h', '8h', '12h', '1d', '1w', '1M')
  ),
  constraint market_candles_time_positive check (time > 0)
);

comment on column public.market_candles.time is 'Candle open time, unix epoch milliseconds.';

-- Every upstream fetch window, so known-empty or recently-fetched ranges are not
-- requested again inside the cooldown (Yahoo rate limits, closed stock sessions).
create table if not exists public.market_fetch_windows (
  venue text not null,
  symbol text not null,
  interval text not null,
  window_start bigint not null,
  window_end bigint not null,
  bars integer not null default 0,
  fetched_at timestamptz not null default now(),
  constraint market_fetch_windows_pk primary key (venue, symbol, interval, window_start, window_end)
);

create index if not exists market_fetch_windows_recent_idx
  on public.market_fetch_windows (venue, symbol, interval, fetched_at desc);

-- Resumable backfill progress: how far back/forward each series has been synced.
create table if not exists public.market_ingestion_state (
  venue text not null,
  symbol text not null,
  interval text not null,
  oldest_time bigint,
  newest_time bigint,
  updated_at timestamptz not null default now(),
  constraint market_ingestion_state_pk primary key (venue, symbol, interval)
);

alter table public.market_candles enable row level security;
alter table public.market_fetch_windows enable row level security;
alter table public.market_ingestion_state enable row level security;

revoke all on public.market_candles from public;
revoke all on public.market_candles from anon;
revoke all on public.market_candles from authenticated;
revoke all on public.market_fetch_windows from public;
revoke all on public.market_fetch_windows from anon;
revoke all on public.market_fetch_windows from authenticated;
revoke all on public.market_ingestion_state from public;
revoke all on public.market_ingestion_state from anon;
revoke all on public.market_ingestion_state from authenticated;

grant select, insert, update on public.market_candles to service_role;
grant select, insert, update on public.market_fetch_windows to service_role;
grant select, insert, update on public.market_ingestion_state to service_role;
