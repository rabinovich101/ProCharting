-- Scanner snapshot: one row per venue/symbol/interval carrying every precomputable metric at the
-- latest settled candle. This is what makes a full-universe scan a single indexed query instead of
-- 12,690 symbols x N timeframes of recomputation per request.
--
-- It is a materialization, never a source of truth: `market_candles` remains authoritative and the
-- whole table can be rebuilt from it. Same access pattern as migration 006 -- RLS on, service_role
-- only, API roles locked out.

create table if not exists public.scanner_metrics (
  venue text not null,
  symbol text not null,
  interval text not null,

  -- Identity of the computation, so a stale or foreign-versioned row can be rejected rather than
  -- silently answering a scan. `as_of` is the settled candle's open time; `candle_revision` is the
  -- `market_candle_revisions` watermark the row was computed from, so a backfill restating old
  -- history invalidates exactly the series it touched.
  as_of bigint not null,
  algo_version text not null,
  candle_revision bigint not null,
  bars integer not null,

  -- The settled candle itself.
  open double precision not null,
  high double precision not null,
  low double precision not null,
  close double precision not null,
  volume double precision not null default 0,

  -- Every computed metric, keyed by the scanner's own canonical column names (`SMA50`, `RSI`,
  -- `BB.upper`, `MACD.macd`, ...) with no timeframe suffix -- the suffix is a query-side concept
  -- and the row's `interval` already carries it. Sharing the key space with
  -- `scannerIndicatorColumn()` is what lets the app's existing matchers read a returned row
  -- unchanged.
  values jsonb not null default '{}'::jsonb,
  -- The same keys one settled bar earlier, for the `crosses up` / `crosses down` operators, which
  -- are the only conditions that read an offset.
  previous_values jsonb not null default '{}'::jsonb,

  updated_at timestamptz not null default now(),

  -- Indexed scalars are GENERATED from `values` rather than written alongside it, so a hot column
  -- and the metric it indexes cannot drift apart.
  quote_volume double precision generated always as (close * volume) stored,
  change_percent double precision generated always as ((values ->> 'change')::double precision) stored,
  relative_volume double precision generated always as ((values ->> 'relative_volume_10d_calc')::double precision) stored,
  rsi double precision generated always as ((values ->> 'RSI')::double precision) stored,
  adx double precision generated always as ((values ->> 'ADX')::double precision) stored,
  atr double precision generated always as ((values ->> 'ATR')::double precision) stored,
  sma_50 double precision generated always as ((values ->> 'SMA50')::double precision) stored,
  sma_200 double precision generated always as ((values ->> 'SMA200')::double precision) stored,
  ema_50 double precision generated always as ((values ->> 'EMA50')::double precision) stored,
  ema_200 double precision generated always as ((values ->> 'EMA200')::double precision) stored,

  constraint scanner_metrics_pk primary key (venue, symbol, interval),
  constraint scanner_metrics_venue check (venue in ('stocks', 'indices')),
  constraint scanner_metrics_interval check (
    interval in ('1m', '5m', '15m', '30m', '1h', '4h', '8h', '12h', '1d', '1w', '1M')
  ),
  constraint scanner_metrics_as_of_positive check (as_of > 0),
  constraint scanner_metrics_bars_positive check (bars > 0),
  constraint scanner_metrics_ohlc_finite check (
    open > 0 and high > 0 and low > 0 and close > 0 and volume >= 0
  ),
  constraint scanner_metrics_hl_envelope check (high >= low)
);

comment on column public.scanner_metrics.as_of is 'Settled candle open time, unix epoch milliseconds.';
comment on column public.scanner_metrics.values is 'Metrics keyed by canonical scanner column names, no timeframe suffix.';

-- A scan always pins venue+interval first, then narrows and sorts. These cover the default sort
-- (most-traded first) and the filters common enough to be worth their write cost.
create index if not exists scanner_metrics_traded_idx
  on public.scanner_metrics (venue, interval, quote_volume desc, symbol);
create index if not exists scanner_metrics_change_idx
  on public.scanner_metrics (venue, interval, change_percent);
create index if not exists scanner_metrics_close_idx
  on public.scanner_metrics (venue, interval, close);
create index if not exists scanner_metrics_rsi_idx
  on public.scanner_metrics (venue, interval, rsi)
  where rsi is not null;
create index if not exists scanner_metrics_relative_volume_idx
  on public.scanner_metrics (venue, interval, relative_volume)
  where relative_volume is not null;

-- Coverage and staleness reporting: "how much of this interval is current" is one grouped read.
create index if not exists scanner_metrics_coverage_idx
  on public.scanner_metrics (venue, interval, algo_version, as_of);

-- The scan boundary caches the whole base row set and re-reads it only when the snapshot has moved.
-- This makes that watermark probe an index-only scan instead of a sequential one.
create index if not exists scanner_metrics_watermark_idx
  on public.scanner_metrics (venue, interval, updated_at desc);

alter table public.scanner_metrics enable row level security;

revoke all on public.scanner_metrics from public;
revoke all on public.scanner_metrics from anon;
revoke all on public.scanner_metrics from authenticated;

grant select, insert, update, delete on public.scanner_metrics to service_role;
