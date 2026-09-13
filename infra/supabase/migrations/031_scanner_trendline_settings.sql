-- The Auto Trend Line settings the snapshot precomputes.
--
-- Every other precomputed condition -- Supertrend, the MACD pivot divergence, the volume-scored
-- S/R levels -- takes no parameter, so the snapshot can hold the single value each one has. Trend
-- lines expose seven settings, so there is no finite set of values to store, and that is why they
-- were rebuilt per scan instead. Rebuilding them cannot reach the universe: measured at 4.7ms per
-- symbol at the default 750-bar lookback and 10.4ms at 1500, a full pass is one to two minutes of
-- single-threaded work, so the request path could only ever answer on the most-traded few hundred
-- -- and that ordering biases the market rather than sampling it.
--
-- This table is the missing middle. The snapshot holds the settings scans actually ask for: a scan
-- registers the set its filters name, the refresh worker computes that set alongside the base
-- metrics for every series it touches, and the values land in `scanner_metrics.values` under keys
-- that already carry the settings signature (`ATLR@5:1500:3:3:0.35:0:0`). A set nothing has used
-- for a week is pruned, and each venue/interval keeps a bounded number of them, so the worker's
-- per-series cost stays bounded no matter how many settings combinations get tried.
--
-- Registration is a write on a read path, deliberately: the alternative is asking the user to
-- declare their settings somewhere before scanning with them.

create table if not exists public.scanner_trendline_settings (
  venue text not null,
  interval text not null,

  -- `scannerTrendlineOptionsSuffix()` -- the empty string for the shipped defaults, otherwise
  -- `@pivot:lookback:touches:lines:tolerance:min:max`. It is the same string the stored column
  -- keys carry, so a row here names exactly the keys it produces in `scanner_metrics.values`.
  signature text not null,

  -- The normalized settings themselves. The signature is derived from these and could be
  -- reconstructed, but the worker must not have to parse a key back into numbers to do its work.
  options jsonb not null,

  -- Drives both the LRU cap and the idle prune. Touched by every scan that names the set.
  -- `clock_timestamp()`, not `now()`: two sets registered inside one transaction would otherwise
  -- share a timestamp exactly, and the eviction order between them would be arbitrary.
  last_used_at timestamptz not null default clock_timestamp(),
  created_at timestamptz not null default clock_timestamp(),

  constraint scanner_trendline_settings_pk primary key (venue, interval, signature),
  constraint scanner_trendline_settings_venue check (venue in ('stocks', 'indices')),
  constraint scanner_trendline_settings_interval check (
    interval in ('1m', '5m', '15m', '30m', '1h', '4h', '8h', '12h', '1d', '1w', '1M')
  ),
  constraint scanner_trendline_settings_options check (jsonb_typeof(options) = 'object')
);

comment on table public.scanner_trendline_settings is
  'Auto Trend Line settings sets the scanner snapshot precomputes; registered by scans, pruned when unused.';
comment on column public.scanner_trendline_settings.signature is
  'scannerTrendlineOptionsSuffix() for the set: empty for shipped defaults, else @pivot:lookback:touches:lines:tolerance:min:max.';

-- The worker reads every set for one venue/interval on each drain, and the LRU cap reads the same
-- rows ordered by use.
create index if not exists scanner_trendline_settings_usage_idx
  on public.scanner_trendline_settings (venue, interval, last_used_at desc);

alter table public.scanner_trendline_settings enable row level security;

revoke all on public.scanner_trendline_settings from public;
revoke all on public.scanner_trendline_settings from anon;
revoke all on public.scanner_trendline_settings from authenticated;

grant select, insert, update, delete on public.scanner_trendline_settings to service_role;
