-- Persist whole-row candle provenance so a lower-quality provider response
-- cannot overwrite a previously stored consolidated SIP row.

alter table public.market_candles
  add column if not exists source_provider text not null default 'legacy';

do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conname = 'market_candles_source_provider'
       and conrelid = 'public.market_candles'::regclass
  ) then
    alter table public.market_candles
      add constraint market_candles_source_provider
      check (source_provider in ('legacy', 'external', 'yahoo', 'alpaca_sip'));
  end if;
end
$$;

comment on column public.market_candles.source_provider is
  'Whole-row OHLCV source. alpaca_sip outranks yahoo, legacy, and external writes.';
