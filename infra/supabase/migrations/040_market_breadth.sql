-- Precomputed market breadth (chartsgap group 1b), written by the market-data breadth worker.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table if not exists public.market_breadth_universes (
  universe text primary key,
  symbols text[] not null,              -- the list the stored sessions were built from; sorted, lake form (BRK-B)
  symbols_hash text not null,           -- sha256 of symbols joined by ','
  member_count integer not null,        -- "requested" in the coverage rule
  pending_symbols text[],               -- newest pushed list that differs from symbols
  pending_hash text,
  pending_count integer,
  pending_since timestamptz,            -- reset whenever the pending list changes
  algorithm text,                       -- kernel version + minimum history the sessions were built with
  rebuilt_at timestamptz,               -- start of the last committed full build; null until the first
  changed_from bigint,                  -- earliest changed candle time routed here, not yet claimed
  claimed_from bigint,                  -- earliest changed time claimed by a tail pass that has not committed
  tail_written_at timestamptz,
  history_changes bigint not null default 0,        -- +1 per tail pass that claimed a change older than the tail horizon
  history_changes_built bigint not null default 0,  -- history_changes read by the last full build before its first candle read
  created_at timestamptz not null default now(),
  constraint market_breadth_universes_id
    check (universe ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(universe) <= 32),
  constraint market_breadth_universes_members
    check (member_count = cardinality(symbols) and member_count between 1 and 8000),
  constraint market_breadth_universes_pending check (
    (pending_symbols is null) = (pending_hash is null)
    and (pending_symbols is null) = (pending_count is null)
    and (pending_symbols is null) = (pending_since is null)
    and (pending_count is null or pending_count = cardinality(pending_symbols)))
);

create table if not exists public.market_breadth_sessions (
  universe text not null references public.market_breadth_universes (universe) on delete cascade,
  period smallint not null,
  time bigint not null,                 -- the members' 1d candle time, epoch ms, as market_candles
  counted integer not null,
  above_open integer not null,
  above_high integer not null,
  above_low integer not null,
  above_close integer not null,
  constraint market_breadth_sessions_pk primary key (universe, period, time),
  constraint market_breadth_sessions_period check (period in (5, 20, 50, 100, 150, 200)),
  constraint market_breadth_sessions_counts check (counted > 0
    and above_open between 0 and counted and above_high between 0 and counted
    and above_low between 0 and counted and above_close between 0 and counted)
) with (fillfactor = 90);

create table if not exists public.market_breadth_leases (
  name text primary key,
  owner text not null,
  locked_until timestamptz not null
);
-- Every worker write transaction renews the lease first, so a replay locks this table before the
-- others the worker writes: it waits for a transaction in flight instead of deadlocking with it.
alter table public.market_breadth_leases enable row level security;

-- The worker's claim reads only marked stocks/1d series; the index holds at most one entry per stock.
create index if not exists market_series_revisions_breadth_marks_idx
  on public.market_series_revisions (symbol)
  where venue = 'stocks' and interval = '1d' and changed_from is not null;

alter table public.market_breadth_universes enable row level security;
alter table public.market_breadth_sessions enable row level security;
revoke all on public.market_breadth_universes, public.market_breadth_sessions,
              public.market_breadth_leases from public, anon, authenticated;
grant select, insert, update, delete on public.market_breadth_universes,
      public.market_breadth_sessions, public.market_breadth_leases to service_role;
commit;
