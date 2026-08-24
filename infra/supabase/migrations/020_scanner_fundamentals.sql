-- Fundamentals and classification for the scanner's stock universe. These fields cannot be derived
-- from OHLC, so they keep their upstream provider -- but the provider now runs in a background
-- worker on a fixed cadence instead of on the user request path. The app previously cached the same
-- payload for 60 seconds per process, so an equivalent refresh interval is a freshness no-op while
-- removing a third-party call from every scan.
--
-- Snapshot semantics: a failed refresh leaves the previous rows in place and records the failure in
-- `scanner_fundamentals_runs`. A blank scanner is never the right answer to a provider outage.

create table if not exists public.scanner_fundamentals (
  symbol text not null,

  -- Classification, filtered by equality or substring, so these stay real columns.
  name text not null default '',
  market text not null default '',
  currency text not null default 'USD',
  sector text,
  industry text,
  country text,
  icon_url text,

  -- Index membership is an OR-union filter (`belongs to any selected index`), which is what the
  -- array containment operator expresses directly.
  index_ids text[] not null default '{}',

  -- Date filters read these directly rather than through the jsonb.
  earnings_next_date bigint,
  earnings_date bigint,

  -- Every numeric fundamental, keyed by its `ScannerRow` field name (`marketCap`, `peRatio`,
  -- `revenueGrowth`, ...). Same shape rule as `scanner_metrics.values`: the key space is the
  -- app's own, so a returned row needs no translation layer.
  values jsonb not null default '{}'::jsonb,

  source_version text not null,
  fetched_at timestamptz not null default now(),

  -- The two fundamentals in SCANNER_SORT_KEYS, generated so they cannot drift from `values`.
  market_cap double precision generated always as ((values ->> 'marketCap')::double precision) stored,
  pe_ratio double precision generated always as ((values ->> 'peRatio')::double precision) stored,

  constraint scanner_fundamentals_pk primary key (symbol),
  constraint scanner_fundamentals_earnings_next_positive check (
    earnings_next_date is null or earnings_next_date > 0
  ),
  constraint scanner_fundamentals_earnings_positive check (
    earnings_date is null or earnings_date > 0
  )
);

comment on column public.scanner_fundamentals.values is 'Numeric fundamentals keyed by ScannerRow field name.';
comment on column public.scanner_fundamentals.index_ids is 'Canonical scanner index ids; OR-union membership.';

create index if not exists scanner_fundamentals_market_cap_idx
  on public.scanner_fundamentals (market_cap desc nulls last);
create index if not exists scanner_fundamentals_sector_idx
  on public.scanner_fundamentals (sector) where sector is not null;
create index if not exists scanner_fundamentals_industry_idx
  on public.scanner_fundamentals (industry) where industry is not null;
create index if not exists scanner_fundamentals_index_ids_idx
  on public.scanner_fundamentals using gin (index_ids);

-- One row per refresh attempt, so a silently stale snapshot is impossible to miss: the scan
-- boundary reads the newest run to decide whether to warn about the fundamentals age.
create table if not exists public.scanner_fundamentals_runs (
  id bigint generated always as identity primary key,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running',
  rows_written integer not null default 0,
  source_version text,
  error text,

  constraint scanner_fundamentals_runs_status check (status in ('running', 'succeeded', 'failed'))
);

create index if not exists scanner_fundamentals_runs_recent_idx
  on public.scanner_fundamentals_runs (started_at desc);

alter table public.scanner_fundamentals enable row level security;
alter table public.scanner_fundamentals_runs enable row level security;

revoke all on public.scanner_fundamentals from public;
revoke all on public.scanner_fundamentals from anon;
revoke all on public.scanner_fundamentals from authenticated;
revoke all on public.scanner_fundamentals_runs from public;
revoke all on public.scanner_fundamentals_runs from anon;
revoke all on public.scanner_fundamentals_runs from authenticated;

grant select, insert, update, delete on public.scanner_fundamentals to service_role;
grant select, insert, update on public.scanner_fundamentals_runs to service_role;
grant usage on sequence public.scanner_fundamentals_runs_id_seq to service_role;
