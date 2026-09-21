-- A census of the bar times the lake actually holds, so a gap can be suspected without a provider.
begin;

-- How many distinct symbols hold a bar at one venue/interval/time.
--
-- This is an observation, never a verdict. A time many symbols share was a trading session; a time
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

alter table public.market_sessions enable row level security;
revoke all on public.market_sessions from public, anon, authenticated;
grant select, insert, update, delete on public.market_sessions to service_role;

commit;
