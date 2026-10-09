-- Company financials for the chart's Financials view: SEC statements (10-K/10-Q companyfacts) and
-- TradingView's statement history, stored as one JSON document per entity and source. The
-- scanner's leader-only financials worker writes these tables on demand; its GET /financials reads
-- them. Nothing here is reachable from a browser session.
--
-- financials_symbols
--   One row per directory symbol someone opened or the worker prewarms. It holds the symbol's
--   identity (exchange, view kind, CIK) and its refresh request. The request is a lease queue like
--   scanner_refresh_queue, except the row stays when the request is done: `requested_at` is null
--   when nothing is requested and is the claim generation otherwise, and a completion clears it
--   only if it still equals the generation that was claimed. `last_viewed_at` is '-infinity' for a
--   prewarmed symbol nobody has opened, so it never counts as viewed.
--
-- financials_filers
--   Per CIK, the newest 10-K/10-Q accession whose companyfacts the stored document was built from.
--   An unchanged accession means companyfacts has nothing new, and the worker skips the download.
--
-- financials_documents
--   SEC documents are keyed by CIK, because GOOG and GOOGL are one filer with one set of
--   statements. TradingView documents are keyed by symbol, because per-share figures differ
--   between BRK.A and BRK.B. `status = 'empty'` is a settled answer: the source has nothing for
--   this entity, so it is not refetched every pass. `checked_at` moves on every confirmation;
--   `fetched_at` and `content_hash` move only when the content changes.
--
-- financials_runs
--   One row per worker pass that claimed work. Pruned after 30 days by the worker.
--
-- financials_worker_heartbeat
--   The worker's liveness: one row, rewritten on every loop iteration, including while it is idle
--   and while it sleeps through the 07:55-08:50 quiet window. A healthy worker with nothing due
--   writes no runs, so liveness cannot be read from financials_runs.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table if not exists public.financials_symbols (
  symbol text primary key,
  exchange text not null default '',
  view_kind text not null default 'company',
  cik text,
  multi_class_issuer boolean not null default false,
  identity_checked_at timestamptz,
  last_viewed_at timestamptz not null default now(),
  tradingview_checked_at timestamptz,
  requested_at timestamptz,
  priority smallint not null default 2,
  locked_until timestamptz,
  attempts integer not null default 0,
  next_attempt_at timestamptz,
  last_error text,
  constraint financials_symbols_view_kind check (view_kind in ('company', 'fund', 'none')),
  constraint financials_symbols_cik check (cik ~ '^[0-9]{10}$'),
  constraint financials_symbols_priority check (priority between 0 and 3),
  constraint financials_symbols_attempts check (attempts >= 0)
) with (fillfactor = 70);

-- The claim reads requested rows in (priority, requested_at) order; most rows are not requested.
create index if not exists financials_symbols_claim_idx
  on public.financials_symbols (priority, requested_at)
  where requested_at is not null;
-- The prune keeps a CIK's document while any symbol still maps to it.
create index if not exists financials_symbols_cik_idx on public.financials_symbols (cik);
create index if not exists financials_symbols_last_viewed_at_idx
  on public.financials_symbols (last_viewed_at);

create table if not exists public.financials_filers (
  cik text primary key,
  latest_periodic_accession text,
  checked_at timestamptz,
  constraint financials_filers_cik check (cik ~ '^[0-9]{10}$')
);

create table if not exists public.financials_documents (
  entity_kind text not null,
  entity_key text not null,
  source text not null,
  schema_version smallint not null,
  status text not null,
  content_hash text,
  document jsonb,
  as_of date,
  fetched_at timestamptz not null default now(),
  checked_at timestamptz not null default now(),
  constraint financials_documents_pk primary key (entity_kind, entity_key, source),
  constraint financials_documents_entity_kind check (entity_kind in ('cik', 'symbol')),
  constraint financials_documents_source check (source in ('sec-statements', 'tradingview')),
  constraint financials_documents_source_entity check (
    (source = 'sec-statements') = (entity_kind = 'cik')
  ),
  constraint financials_documents_cik_key check (
    entity_kind <> 'cik' or entity_key ~ '^[0-9]{10}$'
  ),
  constraint financials_documents_status check (status in ('ready', 'empty')),
  constraint financials_documents_content_hash check (content_hash ~ '^[0-9a-f]{64}$'),
  constraint financials_documents_content check (
    (status = 'ready' and document is not null and content_hash is not null)
    or (status = 'empty' and document is null and content_hash is null)
  )
);

create table if not exists public.financials_runs (
  id bigint generated always as identity primary key,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running',
  symbols_processed integer not null default 0,
  sec_requests integer not null default 0,
  tradingview_requests integer not null default 0,
  error text,
  constraint financials_runs_status check (status in ('running', 'succeeded', 'failed'))
);

create index if not exists financials_runs_started_at_idx
  on public.financials_runs (started_at desc);

create table if not exists public.financials_worker_heartbeat (
  id smallint primary key default 1,
  beat_at timestamptz not null,
  state text not null,
  constraint financials_worker_heartbeat_single_row check (id = 1),
  constraint financials_worker_heartbeat_state check (
    state in ('working', 'idle', 'quiet-window', 'sec-disabled')
  )
);

alter table public.financials_symbols enable row level security;
alter table public.financials_filers enable row level security;
alter table public.financials_documents enable row level security;
alter table public.financials_runs enable row level security;
alter table public.financials_worker_heartbeat enable row level security;

revoke all on public.financials_symbols, public.financials_filers, public.financials_documents,
              public.financials_runs, public.financials_worker_heartbeat
  from public, anon, authenticated;
grant select, insert, update, delete on public.financials_symbols, public.financials_filers,
      public.financials_documents, public.financials_runs, public.financials_worker_heartbeat
  to service_role;
grant usage on sequence public.financials_runs_id_seq to service_role;

commit;
