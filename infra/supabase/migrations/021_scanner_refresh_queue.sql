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

-- The venue filter matches scanner_refresh_queue_venue above. It belongs here and not only in
-- migration 026 (which re-states these bodies): every deploy re-applies this file, so between 021
-- and 026 the broad version was live, and any forex/commodities/bonds candle written in that
-- window failed the queue's CHECK and took the candle insert down with it.
create or replace function public.enqueue_scanner_refresh_from_new_rows()
returns trigger
language plpgsql
as $$
begin
  insert into public.scanner_refresh_queue (venue, symbol, interval, enqueued_at)
  select venue, symbol, interval, clock_timestamp()
    from new_rows
   where venue in ('stocks', 'indices')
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
   where venue in ('stocks', 'indices')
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
--
-- Filtered to the venues the scanner serves, for the same reason migration 026 narrows the
-- enqueue triggers rather than widening scanner_refresh_queue_venue: the scanner is a US-equity
-- screener and cannot snapshot a currency pair or a futures contract. The filter also has to be
-- here because there is no migration ledger -- every deploy re-applies this file, so once the lake
-- holds a forex/commodities/bonds candle an unfiltered seed reads it back and fails the queue's
-- CHECK, aborting the run at 021 and never reaching 026's fix.
--
-- "First snapshot" is meant literally, and the NOT EXISTS is what makes it so. Without it this
-- re-queues every series in the lake on every replay -- and because the runner replays the whole
-- phase whenever any migration's fingerprint changes, editing an unrelated file re-seeds tens of
-- thousands of series. The snapshot worker then drains that against a multi-gigabyte table, which
-- pins the disk: measured 94.7% iowait and load 6.6 on 3 vCPUs, with candle reads at 15s and the
-- deploy's own readiness gates failing on the slowness for hours. A series that already has a
-- snapshot needs no first one, and the scanner re-queues genuinely stale rows itself at startup
-- through enqueueStaleSeries.
--
-- The series come from a walk of the primary key, one probe per series as in 037, rather than from
-- grouping every stored bar, which a replay would otherwise read in full.
with recursive candles as (
  (select venue, symbol, interval from public.market_candles
    order by venue, symbol, interval limit 1)
  union all
  select following.* from candles previous cross join lateral (
    select venue, symbol, interval from public.market_candles
     where (venue, symbol, interval) > (previous.venue, previous.symbol, previous.interval)
     order by venue, symbol, interval limit 1
  ) following
)
insert into public.scanner_refresh_queue (venue, symbol, interval)
select candles.venue, candles.symbol, candles.interval
  from candles
 where candles.venue in ('stocks', 'indices')
   and not exists (
     select 1 from public.scanner_metrics snapshot
      where snapshot.venue = candles.venue
        and snapshot.symbol = candles.symbol
        and snapshot.interval = candles.interval
   )
on conflict (venue, symbol, interval) do nothing;

alter table public.scanner_refresh_queue enable row level security;

revoke all on public.scanner_refresh_queue from public;
revoke all on public.scanner_refresh_queue from anon;
revoke all on public.scanner_refresh_queue from authenticated;

grant select, insert, update, delete on public.scanner_refresh_queue to service_role;
