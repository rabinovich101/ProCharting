-- Re-snapshots a stock or index when its listing-inception marker (053) changes.
--
-- A daily snapshot row carries All-time extremes, and VWAP periods that open before its first
-- stored bar, only when the stored history reaches the listing. Weekly and monthly rows borrow that
-- from the daily series. The snapshot reads the marker once per refresh, and refreshes are queued
-- by candle writes (021). A marker write changes no candle: the nightly sweep and the data-quality
-- audit write first_trade_time after the candles of the same response, and history mode writes
-- history_start_time where it found no candle at all. Without this trigger a row computed before
-- its marker arrived keeps the old answer until the series' next candle, and for good once the
-- symbol stops trading.
--
-- Row-level and narrow. It fires only on an UPDATE that names a marker column (market-data's
-- `updateFirstTradeTime` and `markHistoryStartVerified`), never on the bound updates of every
-- candle write, and only when a daily marker value changed.
--
-- Replay-safe: the function is replaced in place, and the trigger is created only when the catalog
-- lacks it, so a replay takes no lock on market_ingestion_state.

begin;
set local lock_timeout = '5s';

create or replace function public.enqueue_scanner_refresh_from_inception_marker()
returns trigger
language plpgsql
as $$
begin
  insert into public.scanner_refresh_queue (venue, symbol, interval, enqueued_at)
  select state.venue, state.symbol, state.interval, clock_timestamp()
    from public.market_ingestion_state as state
   where state.venue in ('stocks', 'indices')
     and state.venue = new.venue
     and state.symbol = new.symbol
     and state.interval in ('1d', '1w', '1M')
  on conflict (venue, symbol, interval) do update set
    enqueued_at = excluded.enqueued_at,
    locked_until = null,
    attempts = 0;
  return null;
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_trigger
     where tgrelid = 'public.market_ingestion_state'::regclass
       and tgname = 'market_ingestion_state_inception_scanner_enqueue'
  ) then
    create trigger market_ingestion_state_inception_scanner_enqueue
    after update of first_trade_time, history_start_time on public.market_ingestion_state
    for each row
    when (
      new.interval = '1d'
      and new.venue in ('stocks', 'indices')
      and (
        old.first_trade_time is distinct from new.first_trade_time
        or old.history_start_time is distinct from new.history_start_time
      )
    )
    execute function public.enqueue_scanner_refresh_from_inception_marker();
  end if;
end $$;

commit;
