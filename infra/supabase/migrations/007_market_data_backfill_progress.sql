-- Provider-aware forward-tail progress and a bounded retry marker for series
-- that currently return no candles. Candle bounds remain actual candle times;
-- tail_cursor is wall-clock fetch coverage and may advance across no-trade spans.

alter table public.market_fetch_windows
  add column if not exists provider text;

-- Fetch-window rows are a disposable cooldown cache. Legacy rows have no
-- provider provenance, so discard them rather than letting them suppress a
-- fetch from the wrong upstream.
delete from public.market_fetch_windows where provider is null;

alter table public.market_fetch_windows
  alter column provider set not null;

alter table public.market_fetch_windows
  drop constraint if exists market_fetch_windows_pk;

do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conname = 'market_fetch_windows_provider_pk'
       and conrelid = 'public.market_fetch_windows'::regclass
  ) then
    alter table public.market_fetch_windows
      add constraint market_fetch_windows_provider_pk
      primary key (venue, symbol, interval, provider, window_start, window_end);
  end if;
end
$$;

do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conname = 'market_fetch_windows_provider'
       and conrelid = 'public.market_fetch_windows'::regclass
  ) then
    alter table public.market_fetch_windows
      add constraint market_fetch_windows_provider
      check (provider in ('yahoo', 'alpaca'));
  end if;
end
$$;

drop index if exists public.market_fetch_windows_recent_idx;
create index if not exists market_fetch_windows_provider_recent_idx
  on public.market_fetch_windows (venue, symbol, interval, provider, fetched_at desc);

comment on column public.market_fetch_windows.provider is
  'Actual upstream provider that established this fetch coverage.';

alter table public.market_ingestion_state
  add column if not exists tail_cursor bigint,
  add column if not exists tail_provider text,
  add column if not exists tail_contiguous boolean not null default true,
  add column if not exists unavailable_until timestamptz;

do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conname = 'market_ingestion_state_tail_provider'
       and conrelid = 'public.market_ingestion_state'::regclass
  ) then
    alter table public.market_ingestion_state
      add constraint market_ingestion_state_tail_provider
      check (tail_provider is null or tail_provider in ('yahoo', 'alpaca'));
  end if;
end
$$;

comment on column public.market_ingestion_state.tail_cursor is
  'Wall-clock end of the latest forward-tail window covered by tail_provider.';
comment on column public.market_ingestion_state.tail_provider is
  'Actual upstream provider that established tail_cursor or the current no-data retry marker.';
comment on column public.market_ingestion_state.tail_contiguous is
  'Whether tail_cursor coverage is proven contiguous with newest_time.';
comment on column public.market_ingestion_state.unavailable_until is
  'Do not retry a first-time no-data series for tail_provider before this time.';
