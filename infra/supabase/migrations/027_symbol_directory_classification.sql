-- Sector and industry for the instruments in the symbol directory.
--
-- The chart's details pane (right widget bar, under the watchlist) has always had a slot for an
-- instrument's classification -- the CSS rule is even named `.wb-details-sector` -- but it rendered
-- a per-asset-class constant (`Stocks · Equity`) because nothing supplied the real values. These
-- two columns are that supply.
--
-- Why here and not in `scanner_fundamentals`, which already stores the same two fields: that
-- snapshot filters `type = 'stock'`, so every ETF is absent -- SPY and QQQ would have no
-- classification -- and it is read only by the bulk `/scan` path. The directory already carries
-- exactly the instrument set the details pane can be opened on (`stock`, `fund`, `dr`) and already
-- answers per-symbol lookups over the scanner's HTTP boundary.
--
-- Why a separate `classification_fetched_at` rather than reusing `fetched_at`: the two fields are
-- refreshed on deliberately different cadences. Identity (name, exchange, logo, market cap) turns
-- over in hours and rides the 6h directory refresh; a company's sector effectively never changes,
-- so it rides its own 48h pass. One timestamp cannot describe two cadences, and without the second
-- one a silently stale classification would be invisible.
--
-- Note for whoever next edits `upsertSymbolDirectory`: the 6h identity upsert deliberately does NOT
-- list these columns in its `on conflict do update set`. Adding them there would blank every
-- classification in the table every six hours.

alter table public.symbol_directory add column if not exists sector text;
alter table public.symbol_directory add column if not exists industry text;
alter table public.symbol_directory add column if not exists classification_fetched_at timestamptz;

comment on column public.symbol_directory.sector is
  'TradingView sector, verbatim title case (e.g. "Electronic Technology"). Refreshed on its own cadence, not with identity.';
comment on column public.symbol_directory.industry is
  'TradingView industry, verbatim title case (e.g. "Semiconductors").';
comment on column public.symbol_directory.classification_fetched_at is
  'When sector/industry were last written. Null means never classified.';

-- Matching the equality/substring filters `scanner_fundamentals` already indexes for these two
-- columns, and partial for the same reason: an unclassified row is not a search target.
create index if not exists symbol_directory_sector_idx
  on public.symbol_directory (sector) where sector is not null;
create index if not exists symbol_directory_industry_idx
  on public.symbol_directory (industry) where industry is not null;

-- One row per refresh attempt, so a silently stale classification is impossible to miss. Same shape
-- as `symbol_directory_runs` and `scanner_fundamentals_runs`; a third worker gets a third ledger
-- rather than sharing one, because "when did classification last succeed" and "when did the
-- directory last succeed" are different questions with different answers.
create table if not exists public.symbol_classification_runs (
  id bigint generated always as identity primary key,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running',
  rows_written integer not null default 0,
  source_version text,
  error text,

  constraint symbol_classification_runs_status check (status in ('running', 'succeeded', 'failed'))
);

create index if not exists symbol_classification_runs_started_at_idx
  on public.symbol_classification_runs (started_at desc);

-- Reachable only by the service role, like every other scanner-owned table: classification is
-- served through the scanner's HTTP boundary, never queried straight from a browser session.
alter table public.symbol_classification_runs enable row level security;

revoke all on public.symbol_classification_runs from public;
revoke all on public.symbol_classification_runs from anon;
revoke all on public.symbol_classification_runs from authenticated;

grant select, insert, update on public.symbol_classification_runs to service_role;
grant usage on sequence public.symbol_classification_runs_id_seq to service_role;
