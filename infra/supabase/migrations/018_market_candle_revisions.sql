-- Compact scanner caches need to observe same-candle inserts, restatements, and deletions. The
-- settled candle time alone is not a data revision: a long backfill can add thousands of symbols
-- without changing that time. One statement-level counter per venue/interval gives readers a cheap,
-- durable watermark.

create table if not exists public.market_candle_revisions (
  venue text not null,
  interval text not null,
  revision bigint not null default 0,
  updated_at timestamptz not null default now(),
  constraint market_candle_revisions_pk primary key (venue, interval),
  constraint market_candle_revisions_venue check (venue in ('stocks', 'indices')),
  constraint market_candle_revisions_interval check (
    interval in ('1m', '5m', '15m', '30m', '1h', '4h', '8h', '12h', '1d', '1w', '1M')
  ),
  constraint market_candle_revisions_nonnegative check (revision >= 0)
);

-- Seeds a first install only. Every deploy that changes any migration replays this file, and after
-- the first run the triggers below keep the counters, so a replay must not read the lake: on
-- 2026-09-26 a walk of it took 18 minutes of a 30-minute deploy on a cold cache.
insert into public.market_candle_revisions (venue, interval, revision)
select venue, interval, 1
  from public.market_candles
 where not exists (select 1 from public.market_candle_revisions)
 group by venue, interval
on conflict (venue, interval) do nothing;

create or replace function public.bump_market_candle_revisions()
returns trigger
language plpgsql
as $$
begin
  insert into public.market_candle_revisions (venue, interval, revision, updated_at)
  select venue, interval, 1, clock_timestamp()
    from new_rows
   group by venue, interval
  on conflict (venue, interval) do update set
    revision = public.market_candle_revisions.revision + 1,
    updated_at = excluded.updated_at;
  return null;
end;
$$;

create or replace function public.bump_market_candle_revisions_from_old_rows()
returns trigger
language plpgsql
as $$
begin
  insert into public.market_candle_revisions (venue, interval, revision, updated_at)
  select venue, interval, 1, clock_timestamp()
    from old_rows
   group by venue, interval
  on conflict (venue, interval) do update set
    revision = public.market_candle_revisions.revision + 1,
    updated_at = excluded.updated_at;
  return null;
end;
$$;

drop trigger if exists market_candles_revision_insert on public.market_candles;
create trigger market_candles_revision_insert
after insert on public.market_candles
referencing new table as new_rows
for each statement execute function public.bump_market_candle_revisions();

drop trigger if exists market_candles_revision_update on public.market_candles;
create trigger market_candles_revision_update
after update on public.market_candles
referencing new table as new_rows
for each statement execute function public.bump_market_candle_revisions();

drop trigger if exists market_candles_revision_delete on public.market_candles;
create trigger market_candles_revision_delete
after delete on public.market_candles
referencing old table as old_rows
for each statement execute function public.bump_market_candle_revisions_from_old_rows();

alter table public.market_candle_revisions enable row level security;

revoke all on public.market_candle_revisions from public;
revoke all on public.market_candle_revisions from anon;
revoke all on public.market_candle_revisions from authenticated;
grant select, insert, update on public.market_candle_revisions to service_role;
