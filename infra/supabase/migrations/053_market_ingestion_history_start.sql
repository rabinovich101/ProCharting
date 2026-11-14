-- Whether a series' stored history reaches the listing's first bar.
--
-- Stored history is not listing history. Each writer seeds a new series at its own depth (the
-- data-quality tail audit about 8 days, the SSE relay 16, a chart cold read about 480 bars, the
-- nightly sweep's bootstrap 500), and only data-quality history mode or a manual backfill deepens
-- it later. Without a marker the scanner cannot tell a listing younger than a window from a
-- long-listed symbol the lake has not deepened (PR #718).
--
-- first_trade_time is Yahoo's meta.firstTradeDate, recorded with the daily candles of the response
-- that carried it. history_start_time is the series' first stored candle once data-quality history
-- mode has found the provider empty, with nothing stored, for a whole window below it. Both live on
-- market_ingestion_state because market_fetch_windows is a disposable cooldown cache.
--
-- Nullable with no default, so adding them changes only the catalog. Guarded by the catalog rather
-- than `add column if not exists`, which takes an ACCESS EXCLUSIVE lock before it checks, on every
-- replay (as in 048).

begin;
set local lock_timeout = '5s';

do $$
begin
  if not exists (
    select 1 from pg_attribute
     where attrelid = 'public.market_ingestion_state'::regclass
       and attname = 'first_trade_time' and not attisdropped
  ) then
    alter table public.market_ingestion_state add column first_trade_time bigint;

    comment on column public.market_ingestion_state.first_trade_time is
      'Yahoo meta.firstTradeDate (epoch ms) from the latest persisted daily response: the listing''s first trade as Yahoo reports it. It can disagree with the first bar Yahoo serves, in both directions.';
  end if;

  if not exists (
    select 1 from pg_attribute
     where attrelid = 'public.market_ingestion_state'::regclass
       and attname = 'history_start_time' and not attisdropped
  ) then
    alter table public.market_ingestion_state add column history_start_time bigint;

    comment on column public.market_ingestion_state.history_start_time is
      'First stored candle (epoch ms) when data-quality history mode last found the provider empty, with nothing stored, for a whole window below it: the provider''s first bar. Null until verified. A value that differs from the current first stored candle is stale.';
  end if;

  if not exists (
    select 1 from pg_attribute
     where attrelid = 'public.market_ingestion_state'::regclass
       and attname = 'history_start_verified_at' and not attisdropped
  ) then
    alter table public.market_ingestion_state add column history_start_verified_at timestamptz;

    comment on column public.market_ingestion_state.history_start_verified_at is
      'When history_start_time was last verified.';
  end if;
end $$;

commit;
