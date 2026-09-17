-- The published ProScript studies whose buy/sell markers the scanner snapshot precomputes.
--
-- Every other precomputed condition screens something the app ships, so the snapshot can hold the
-- one value each of them has. A Community study is not ours: it is a row in `proscript_indicators`
-- that somebody published and can delete, and there is no finite set of them to precompute. This
-- table is the same "missing middle" `scanner_trendline_settings` is for Auto Trend Line settings:
-- the snapshot holds the studies scans actually ask for. A scan registers the study its filter
-- names, the refresh worker runs it alongside the base metrics for every series it touches, and the
-- values land in `scanner_metrics.values` under keys carrying the study's id and source
-- fingerprint. A study nobody has used for a week is pruned, and each venue/interval keeps a
-- bounded number, so the worker's per-series cost stays bounded however many get tried.
--
-- Precomputed rather than rebuilt per scan because the request path biases by traded value, and
-- these studies are small and mid-cap setups by construction. Measured on 51 real stock series,
-- the "Boris Roitbreg 50/150" study fires a buy on 14 ever and on none inside 90 days: the most
-- traded few hundred symbols are exactly where it never fires. Cost is not the reason -- one pass
-- is ~0.33ms per symbol at the median, roughly a seventh of one Auto Trend Line set.

create table if not exists public.scanner_proscript_signals (
  venue text not null,
  interval text not null,

  -- The study itself. This foreign key is the feature's deletion guarantee: a study removed from
  -- the Community library takes its registration with it, so the worker stops computing it, the
  -- keys stop being refreshed, and the filter that named it can no longer be offered or answered.
  -- There is deliberately no copy of the study's source here -- `loadProScriptSignalSets` joins for
  -- it, so there is exactly one place a study's text lives and no way for the two to disagree.
  indicator_id uuid not null
    references public.proscript_indicators (id) on delete cascade,

  -- The first characters of `proscript_indicators.source_hash` as of registration, and the same
  -- string the stored `scanner_metrics.values` keys carry.
  --
  -- It exists because `PATCH /api/indicators/[id]` rewrites `source` under a stable `id`, which no
  -- foreign key and no cascade can see. Without it, an edited study would go on answering from
  -- values computed off source it no longer has until a sweep happened to catch up. With it, the
  -- edited study reads keys nothing carries yet, the scan reports it as still being calculated,
  -- and `swept_at` is cleared so those values are recomputed rather than trusted.
  source_hash text not null,

  -- Drives both the LRU cap and the idle prune; touched by every scan naming the study.
  -- `clock_timestamp()`, not `now()`: two studies registered inside one transaction would share a
  -- timestamp exactly and the eviction order between them would be arbitrary.
  last_used_at timestamptz not null default clock_timestamp(),
  created_at timestamptz not null default clock_timestamp(),

  -- When a full-interval refresh sweep was last claimed for this study. NULL means never swept.
  --
  -- The sweep is a claim rather than a side effect of this row appearing, which is the lesson
  -- migration 032 records: a registry row is durable and a sweep is not, so anything that lost the
  -- sweep left the set permanently dark -- the registry says the snapshot carries it, and every
  -- scan reports it pending forever because nothing enqueues another pass. A scan that still sees
  -- rows without the study's ready marker re-claims once the retry window has passed.
  swept_at timestamptz,

  constraint scanner_proscript_signals_pk primary key (venue, interval, indicator_id),
  constraint scanner_proscript_signals_venue check (venue in ('stocks', 'indices')),
  -- Only the two intervals a study can honestly be evaluated on. A `plotshape` condition is worth
  -- nothing until every series feeding it is finite, and these studies reach back a long way: the
  -- 50/150 one needs 179 bars, which is under nine months of daily bars but fifteen years of
  -- native monthly ones.
  constraint scanner_proscript_signals_interval check (interval in ('1d', '1w')),
  constraint scanner_proscript_signals_source_hash
    check (source_hash ~ '^[a-f0-9]{12}$')
);

comment on table public.scanner_proscript_signals is
  'Published ProScript studies whose plotshape signals the scanner snapshot precomputes; registered by scans, pruned when unused, cascade-deleted with the study.';
comment on column public.scanner_proscript_signals.source_hash is
  'First 12 characters of proscript_indicators.source_hash at registration; the same string the stored scanner_metrics.values keys carry.';
comment on column public.scanner_proscript_signals.swept_at is
  'When a full-interval refresh sweep was last claimed for this study; NULL means never swept, so the next scan that finds rows missing its values claims one.';

-- The worker reads every study for one venue/interval on each drain, and the LRU cap reads the
-- same rows ordered by use.
create index if not exists scanner_proscript_signals_usage_idx
  on public.scanner_proscript_signals (venue, interval, last_used_at desc);

-- The cascade deletes by study; without this it is a sequential scan of the registry per delete.
create index if not exists scanner_proscript_signals_indicator_idx
  on public.scanner_proscript_signals (indicator_id);

alter table public.scanner_proscript_signals enable row level security;

revoke all on public.scanner_proscript_signals from public;
revoke all on public.scanner_proscript_signals from anon;
revoke all on public.scanner_proscript_signals from authenticated;

grant select, insert, update, delete on public.scanner_proscript_signals to service_role;

-- The scanner service joins the registry to the study to read its source. It already reaches
-- `scanner_metrics` and `scanner_trendline_settings` as service_role; this is the same grant for
-- the table it must now read alongside them. Migration 005 created `proscript_indicators` for the
-- app's own anon/authenticated reads and never granted the service role anything.
grant select on public.proscript_indicators to service_role;
