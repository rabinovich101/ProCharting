-- Verify only the bounded stock rows fetched on the current corporate-action basis.
alter table public.market_candles add column if not exists adjustment_epoch bigint;

alter table public.market_fetch_windows add column if not exists adjustment_epoch bigint;

alter table public.market_ingestion_state add column if not exists adjustment_epoch bigint;

create index concurrently if not exists market_candles_stock_adjustment_epoch_idx
  on public.market_candles (symbol, interval, adjustment_epoch, time desc)
  where venue = 'stocks' and adjustment_epoch is not null;
