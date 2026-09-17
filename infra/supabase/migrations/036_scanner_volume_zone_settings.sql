-- The S/R Vol zone geometries the snapshot precomputes.
--
-- Zones were the parameterless condition the rule in ARCHITECTURE.md was written around: one fixed
-- geometry, stored under bare `SRVZS`/`SRVZR` keys, computed for every symbol on every refresh.
-- Letting a trader dial the study's six inputs on a filter breaks that, and the obvious answer --
-- rebuild the dialled geometry per scan in `refine.ts`, the way trend lines fall back -- does not
-- work here, for a reason that is about correctness rather than cost.
--
-- A zone is merged from the daily, weekly and monthly aggregations of ONE daily history, and each
-- tier reads `lookbackBars` of its own bars. 300 monthly bars is about 6,500 business days, so the
-- monthly tier only sees the window the chart sees once roughly 26 years of dailies are in hand.
-- Measured over ten seeded series: at 1,300 daily bars -- the ceiling every `refine.ts` helper
-- clamps to -- the strongest zone matched a full-history run on both sides in 3 of 10 cases at the
-- shipped geometry, with prices up to 21% away, and convergence is not monotone, so there is no
-- shallower depth to settle on. `refine.ts` cannot ask for "all of it": its per-timeframe depth is
-- a number. The snapshot worker already reads the complete daily tail (`limit null`), which is the
-- same read the chart performs to inception, so it is the only place the two screens can agree.
--
-- Hence this table, the same shape `scanner_trendline_settings` has: a scan registers the geometry
-- its filters name, the refresh worker computes that geometry alongside the shipped one for every
-- series it touches, and the values land in `scanner_metrics.values` under keys carrying the
-- settings signature (`SRVZS@20:8:2:300:30:3.31`). A geometry nothing has used for a week is
-- pruned, and each venue keeps a bounded number of them.
--
-- There is no `interval` column, and that is not an omission. A zone has no timeframe -- the point
-- of the 2026-09-15 rework was that its answer stops moving when the chart's timeframe does -- and
-- the values are written only on the daily row, so venue and signature name the work completely.
--
-- Registration is a write on a read path, deliberately: the alternative is asking the user to
-- declare their settings somewhere before scanning with them.

create table if not exists public.scanner_volume_zone_settings (
  venue text not null,

  -- `scannerVolumeZoneOptionsSuffix()` -- never empty here, because the shipped geometry needs no
  -- row: it is computed unconditionally and its keys are the bare ones every row already carries.
  -- Otherwise `@pivot:maxZones:minStrength:historyBars:fibPercent:mergePercent`, in the order the
  -- chart's own Inputs dialog renders them. It is the same string the stored column keys carry, so
  -- a row here names exactly the keys it produces in `scanner_metrics.values`.
  signature text not null,

  -- The normalized settings themselves. The signature is derived from these and could be
  -- reconstructed, but the worker must not have to parse a key back into numbers to do its work.
  options jsonb not null,

  -- Drives both the LRU cap and the idle prune. Touched by every scan that names the geometry.
  -- `clock_timestamp()`, not `now()`: two geometries registered inside one transaction would
  -- otherwise share a timestamp exactly, and the eviction order between them would be arbitrary.
  last_used_at timestamptz not null default clock_timestamp(),
  created_at timestamptz not null default clock_timestamp(),

  -- When a full sweep was last claimed for this geometry. NULL means never swept, which is also
  -- what a repaired row is reset to: an `options` column that drifted from its signature produced
  -- values under the right keys from the wrong geometry, and those have to be recomputed rather
  -- than trusted. The claim, not the insert, is what triggers a sweep -- a registry row is durable
  -- while a sweep is not, and a geometry whose one sweep was lost would otherwise stay dark for
  -- good while every scan reported itself perpetually mid-calculation.
  swept_at timestamptz,

  constraint scanner_volume_zone_settings_pk primary key (venue, signature),
  constraint scanner_volume_zone_settings_venue check (venue in ('stocks', 'indices')),
  constraint scanner_volume_zone_settings_signature check (signature <> ''),
  constraint scanner_volume_zone_settings_options check (jsonb_typeof(options) = 'object')
);

comment on table public.scanner_volume_zone_settings is
  'S/R Vol zone geometries the scanner snapshot precomputes; registered by scans, pruned when unused.';
comment on column public.scanner_volume_zone_settings.signature is
  'scannerVolumeZoneOptionsSuffix() for the geometry: @pivot:maxZones:minStrength:historyBars:fibPercent:mergePercent. The shipped geometry is never stored here.';
comment on column public.scanner_volume_zone_settings.swept_at is
  'When a full refresh sweep was last claimed for this geometry; NULL means never swept, so the next scan that finds rows missing its values claims one.';

-- The worker reads every geometry for one venue on each drain, and the LRU cap reads the same rows
-- ordered by use.
create index if not exists scanner_volume_zone_settings_usage_idx
  on public.scanner_volume_zone_settings (venue, last_used_at desc);

alter table public.scanner_volume_zone_settings enable row level security;

revoke all on public.scanner_volume_zone_settings from public;
revoke all on public.scanner_volume_zone_settings from anon;
revoke all on public.scanner_volume_zone_settings from authenticated;

grant select, insert, update, delete on public.scanner_volume_zone_settings to service_role;
