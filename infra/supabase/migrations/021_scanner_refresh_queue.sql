-- Work queue that drives the scanner snapshot. Candle writes enqueue the exact series they
-- touched; workers drain with FOR UPDATE SKIP LOCKED so more than one can run without coordination
-- and without a thundering herd. Nothing polls, and there is no scheduled full sweep.
--
-- The queue coalesces: a series dirtied a hundred times before a worker reaches it is still one
-- unit of work, because the primary key is the series itself.
--
-- Deliberately NOT included: a persisted recursive-indicator state table. Recomputing a dirty
-- series from its stored tail costs a few milliseconds and the shipped intervals (1d/1w/1M/1h/4h)
-- produce at most a few hundred thousand recomputations a day. Persisting EMA/Wilder state would
-- add ~15 KB of jsonb per series and a whole class of drift bugs to save CPU that is not scarce.
-- The incremental path becomes worth building when 1m/5m ingestion ships; the snapshot's
-- `algo_version` stamp already makes swapping the producer safe.

create table if not exists public.scanner_refresh_queue (
  venue text not null,
  symbol text not null,
  interval text not null,
  enqueued_at timestamptz not null default now(),
  attempts integer not null default 0,
  -- Held by the worker that claimed the row. A dead worker's claim simply expires.
  locked_until timestamptz,
  last_error text,

  constraint scanner_refresh_queue_pk primary key (venue, symbol, interval),
  constraint scanner_refresh_queue_venue check (venue in ('stocks', 'indices')),
  constraint scanner_refresh_queue_interval check (
    interval in ('1m', '5m', '15m', '30m', '1h', '4h', '8h', '12h', '1d', '1w', '1M')
  ),
  constraint scanner_refresh_queue_attempts check (attempts >= 0)
);

-- The claim scan: oldest claimable work first. `nulls first` puts never-claimed rows ahead of
-- expired claims at the same age.
create index if not exists scanner_refresh_queue_claimable_idx
  on public.scanner_refresh_queue (locked_until nulls first, enqueued_at);

create or replace function public.enqueue_scanner_refresh_from_new_rows()
returns trigger
language plpgsql
as $$
begin
  insert into public.scanner_refresh_queue (venue, symbol, interval, enqueued_at)
  select venue, symbol, interval, clock_timestamp()
    from new_rows
   group by venue, symbol, interval
  on conflict (venue, symbol, interval) do update set
    enqueued_at = excluded.enqueued_at,
    -- A fresh candle makes an earlier failure worth retrying immediately.
    locked_until = null,
    attempts = 0;
  return null;
end;
$$;

create or replace function public.enqueue_scanner_refresh_from_old_rows()
returns trigger
language plpgsql
as $$
begin
  insert into public.scanner_refresh_queue (venue, symbol, interval, enqueued_at)
  select venue, symbol, interval, clock_timestamp()
    from old_rows
   group by venue, symbol, interval
  on conflict (venue, symbol, interval) do update set
    enqueued_at = excluded.enqueued_at,
    locked_until = null,
    attempts = 0;
  return null;
end;
$$;

-- Same statement-level shape as migration 018's revision triggers, and it inherits their most
-- useful property: `upsertCandles` guards its DO UPDATE with `is distinct from`, so a byte-identical
-- re-write of the forming candle appears in neither transition table and enqueues nothing.
drop trigger if exists market_candles_scanner_enqueue_insert on public.market_candles;
create trigger market_candles_scanner_enqueue_insert
after insert on public.market_candles
referencing new table as new_rows
for each statement execute function public.enqueue_scanner_refresh_from_new_rows();

drop trigger if exists market_candles_scanner_enqueue_update on public.market_candles;
create trigger market_candles_scanner_enqueue_update
after update on public.market_candles
referencing new table as new_rows
for each statement execute function public.enqueue_scanner_refresh_from_new_rows();

drop trigger if exists market_candles_scanner_enqueue_delete on public.market_candles;
create trigger market_candles_scanner_enqueue_delete
after delete on public.market_candles
referencing old table as old_rows
for each statement execute function public.enqueue_scanner_refresh_from_old_rows();

-- Seed: everything already in the lake needs a first snapshot.
insert into public.scanner_refresh_queue (venue, symbol, interval)
select venue, symbol, interval
  from public.market_candles
 group by venue, symbol, interval
on conflict (venue, symbol, interval) do nothing;

alter table public.scanner_refresh_queue enable row level security;

revoke all on public.scanner_refresh_queue from public;
revoke all on public.scanner_refresh_queue from anon;
revoke all on public.scanner_refresh_queue from authenticated;

grant select, insert, update, delete on public.scanner_refresh_queue to service_role;
