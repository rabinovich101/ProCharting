-- A census of the bar times the lake actually holds, so a gap can be suspected without a provider.
--
-- No explicit transaction: `create index concurrently` cannot run inside one, and every statement
-- here is idempotent on its own, which is what the replayable-migration rule needs. Same shape as
-- `030_stock_candle_adjustment_epochs.sql`.

-- How many distinct symbols hold a bar at one venue/interval/time.
--
-- This is an observation, never a verdict. A time many symbols share was a trading session. A time
-- almost none share is a halt, a late listing, or an artifact. Which counts as "enough" is a policy
-- the reader applies, so it is deliberately not baked in here: the row stays true if the threshold
-- changes. Nothing in this table can prove a gap — it only says where one is worth looking for,
-- which is what keeps a calendar from inventing gaps on holidays and untraded sessions.
create table if not exists public.market_sessions (
  venue text not null check (venue in ('stocks','indices')),
  interval text not null check (interval in ('1m','5m','15m','30m','1h','4h','8h','12h','1d','1w','1M')),
  time bigint not null,
  symbols integer not null check (symbols > 0),
  observed_at timestamptz not null default clock_timestamp(),
  primary key (venue, interval, time)
);

-- The census is always read newest-first over a bounded window.
create index if not exists market_sessions_recent_idx
  on public.market_sessions (venue, interval, time desc);

-- The census needs an index leading with (venue, interval); every existing one on market_candles
-- leads with (venue, symbol) or (symbol). Building it is NOT done here, and deliberately.
--
-- `create index concurrently` on a 3.4 GB table takes longer than a deploy job's remaining budget,
-- and when the job cancels it, PostgreSQL leaves an INVALID index behind. `if not exists` then
-- matches that name on every later run and reports "already exists, skipping" followed by
-- "CREATE INDEX" — so the deploy goes green while the planner ignores the index forever and the
-- census silently reads the whole lake. A slow deploy is recoverable; that is not.
--
-- So: drop an invalid leftover to free the name, and leave building it to an operator with no job
-- timeout over their head. `docs/runbooks/data-quality.md` has the command, and the census refuses
-- to run until the index is valid rather than quietly falling back to a sequential scan.
do $$
begin
  if exists (
    select 1 from pg_index idx
    join pg_class cls on cls.oid = idx.indexrelid
    where cls.relname = 'market_candles_venue_interval_time_idx' and not idx.indisvalid
  ) then
    -- Dropping an invalid index is catalog work, not a rebuild: it holds its lock momentarily.
    execute 'drop index if exists public.market_candles_venue_interval_time_idx';
    raise notice 'dropped an invalid market_candles_venue_interval_time_idx; rebuild it out of band';
  end if;
end $$;

alter table public.market_sessions enable row level security;
revoke all on public.market_sessions from public, anon, authenticated;
grant select, insert, update, delete on public.market_sessions to service_role;
