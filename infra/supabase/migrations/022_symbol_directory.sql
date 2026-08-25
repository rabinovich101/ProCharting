-- The searchable symbol directory behind the chart's Symbol search dialog.
--
-- Search had no local index at all: the browser carried ~25 hardcoded tickers, so every other
-- stock query waited on a Yahoo round trip and the dialog showed "No symbols found" until it
-- returned. This table is that index -- one row per tradable US instrument, refreshed by a
-- background worker, ordered by a popularity signal the previous ranking had no access to.
--
-- Why not reuse `scanner_fundamentals`: that snapshot exists to answer scans and filters
-- `type = 'stock'`, which excludes every ETF -- SPY, QQQ and VOO would be unfindable. A directory
-- is also a different concern on a different cadence (hours, not a minute), and mixing the two
-- would tie the scanner's freshness contract to search.
--
-- Snapshot semantics match `scanner_fundamentals`: a failed refresh leaves the previous rows in
-- place and records the failure in `symbol_directory_runs`. An empty search box is never the right
-- answer to a provider outage.

create table if not exists public.symbol_directory (
  symbol text not null,
  name text not null default '',
  exchange text not null default '',

  -- Upstream instrument class, kept as text rather than an enum so a new class the provider adds
  -- lands in the directory instead of failing the whole refresh.
  instrument_type text not null default 'stock',
  currency text not null default 'USD',
  country text,
  icon_url text,

  -- The ranking tiebreak. Nullable because a listing without a published cap is still findable --
  -- it just sorts after everything that has one.
  market_cap double precision,

  source_version text not null,
  fetched_at timestamptz not null default now(),

  constraint symbol_directory_pk primary key (symbol)
);

comment on table public.symbol_directory is 'Searchable instrument directory for symbol search; refreshed by services/scanner.';
comment on column public.symbol_directory.market_cap is 'Popularity signal used to order matches inside a relevance tier.';

-- Ordering inside every relevance tier.
create index if not exists symbol_directory_market_cap_idx
  on public.symbol_directory (market_cap desc nulls last);

-- `text_pattern_ops` is what makes the anchored `like 'AAP%'` tiers index-eligible under any
-- collation. The unanchored `like '%...%'` tiers still scan, which at this row count costs single
-- digit milliseconds -- cheaper than depending on pg_trgm.
create index if not exists symbol_directory_symbol_prefix_idx
  on public.symbol_directory (symbol text_pattern_ops);
create index if not exists symbol_directory_name_prefix_idx
  on public.symbol_directory (upper(name) text_pattern_ops);

-- One row per refresh attempt, so a silently stale directory is impossible to miss.
create table if not exists public.symbol_directory_runs (
  id bigint generated always as identity primary key,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running',
  rows_written integer not null default 0,
  source_version text,
  error text,

  constraint symbol_directory_runs_status check (status in ('running', 'succeeded', 'failed'))
);

create index if not exists symbol_directory_runs_started_at_idx
  on public.symbol_directory_runs (started_at desc);

-- Reachable only by the service role, like every other scanner-owned table: the directory is served
-- through the scanner's HTTP boundary, never queried straight from a browser session.
alter table public.symbol_directory enable row level security;
alter table public.symbol_directory_runs enable row level security;

revoke all on public.symbol_directory from public;
revoke all on public.symbol_directory from anon;
revoke all on public.symbol_directory from authenticated;
revoke all on public.symbol_directory_runs from public;
revoke all on public.symbol_directory_runs from anon;
revoke all on public.symbol_directory_runs from authenticated;

grant select, insert, update, delete on public.symbol_directory to service_role;
grant select, insert, update on public.symbol_directory_runs to service_role;
grant usage on sequence public.symbol_directory_runs_id_seq to service_role;
