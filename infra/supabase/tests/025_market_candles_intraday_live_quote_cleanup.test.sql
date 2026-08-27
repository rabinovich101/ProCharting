\set ON_ERROR_STOP on

-- Run this integration fixture in a fresh disposable PostgreSQL database.
do $roles$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role;
  end if;
end
$roles$;

create table public.market_candles (
  venue text not null,
  symbol text not null,
  interval text not null,
  time bigint not null,
  open double precision not null,
  high double precision not null,
  low double precision not null,
  close double precision not null,
  volume double precision not null,
  ingested_at timestamptz not null default now(),
  source_provider text not null,
  primary key (venue, symbol, interval, time)
);

-- Reproduce the audit shape created by the original single-phase draft.
create table public.market_candles_intraday_quote_audit (
  venue text not null,
  symbol text not null,
  interval text not null,
  time bigint not null,
  open double precision not null,
  high double precision not null,
  low double precision not null,
  close double precision not null,
  volume double precision not null,
  source_provider text not null,
  ingested_at timestamptz not null,
  canonical_phase bigint not null,
  interval_ms bigint not null,
  removed_at timestamptz not null default now(),
  constraint market_candles_intraday_quote_audit_pk
    primary key (venue, symbol, interval, time)
);

-- This legitimate :00 flat row was removed when the old draft retained only
-- the :30 phase. Current non-flat rows prove that both hourly phases are valid.
insert into public.market_candles_intraday_quote_audit (
  venue, symbol, interval, time, open, high, low, close, volume,
  source_provider, ingested_at, canonical_phase, interval_ms
) values
  ('stocks', 'LEGACY_SPLIT', '1h', 10800000, 101, 101, 101, 101, 0,
   'legacy', now(), 1800000, 3600000),
  ('stocks', 'UNPROVEN', '30m', 1, 50, 50, 50, 50, 0,
   'legacy', now(), 0, 1800000);

insert into public.market_candles values
  ('stocks', 'LEGACY_SPLIT', '1h', 3600000, 100, 102, 99, 101, 20, now(), 'yahoo'),
  ('stocks', 'LEGACY_SPLIT', '1h', 5400000, 101, 104, 100, 103, 30, now(), 'yahoo'),
  ('stocks', 'FRESH_SPLIT', '1h', 3600000, 100, 102, 99, 101, 20, now(), 'yahoo'),
  ('stocks', 'FRESH_SPLIT', '1h', 5400000, 101, 104, 100, 103, 30, now(), 'yahoo'),
  ('stocks', 'FRESH_SPLIT', '1h', 7200000, 103, 103, 103, 103, 0, now(), 'legacy'),
  ('stocks', 'FRESH_SPLIT', '1h', 9000000, 103, 103, 103, 103, 0, now(), 'legacy'),
  ('stocks', 'FRESH_SPLIT', '1h', 9000001, 103, 103, 103, 103, 0, now(), 'yahoo'),
  ('stocks', 'PROVIDER_PHASE', '1h', 5400000, 100, 102, 99, 101, 20, now(), 'yahoo'),
  ('stocks', 'PROVIDER_PHASE', '1h', 7200000, 101, 104, 100, 103, 30, now(), 'alpaca_sip'),
  ('stocks', 'PROVIDER_PHASE', '1h', 10800000, 103, 103, 103, 103, 0, now(), 'legacy'),
  ('stocks', 'ALL_FLAT', '30m', 1, 40, 40, 40, 40, 0, now(), 'yahoo'),
  ('stocks', 'ALL_FLAT', '30m', 2, 41, 41, 41, 41, 0, now(), 'legacy');

\ir ../migrations/025_market_candles_intraday_live_quote_cleanup.post-market-data.sql

do $assert_first_run$
begin
  if not exists (
    select 1
    from public.market_candles
    where symbol = 'LEGACY_SPLIT' and time = 10800000
  ) then
    raise exception 'legacy alternate-phase row was not restored';
  end if;

  if exists (
    select 1
    from public.market_candles
    where symbol = 'UNPROVEN'
  ) then
    raise exception 'unproven legacy audit row was restored';
  end if;

  if (select count(*) from public.market_candles where symbol = 'FRESH_SPLIT') <> 4 then
    raise exception 'fresh split-session cleanup retained the wrong rows';
  end if;

  if not exists (
    select 1
    from public.market_candles_intraday_quote_audit
    where symbol = 'FRESH_SPLIT'
      and time = 9000001
      and canonical_phases = array[0::bigint, 1800000::bigint]
      and not phase_recheck_required
  ) then
    raise exception 'fresh off-phase row was not audited with both phases';
  end if;

  if not exists (
    select 1
    from public.market_candles_intraday_quote_audit
    where symbol = 'LEGACY_SPLIT'
      and phase_recheck_required
  ) then
    raise exception 'legacy audit row lost its replay marker';
  end if;

  if not exists (
    select 1
    from public.market_candles
    where symbol = 'PROVIDER_PHASE'
      and time = 10800000
      and source_provider = 'legacy'
  ) then
    raise exception 'valid legacy row ignored alternate-provider phase evidence';
  end if;

  if (select count(*) from public.market_candles where symbol = 'ALL_FLAT') <> 2 then
    raise exception 'all-flat series without a proven phase was not preserved';
  end if;
end
$assert_first_run$;

-- Replaying must restore an ambiguous historical poll-cluster row, while an
-- already-present provider correction at the same key always wins.
insert into public.market_candles_intraday_quote_audit (
  venue, symbol, interval, time, open, high, low, close, volume,
  source_provider, ingested_at, canonical_phase, canonical_phases,
  interval_ms, artifact_reason
) values
  ('stocks', 'RESTORE', '1h', 7200000, 20, 20, 20, 20, 0,
   'legacy', now(), 0, array[0::bigint], 3600000, 'poll_cluster'),
  ('stocks', 'CORRECTED', '1h', 7200000, 30, 30, 30, 30, 0,
   'legacy', now(), 0, array[0::bigint], 3600000, 'poll_cluster');

insert into public.market_candles values
  ('stocks', 'RESTORE', '1h', 9000000, 20, 22, 19, 21, 50, now(), 'yahoo'),
  ('stocks', 'CORRECTED', '1h', 7200000, 30, 32, 29, 31, 100, now(), 'alpaca_sip');

\ir ../migrations/025_market_candles_intraday_live_quote_cleanup.post-market-data.sql

do $assert_replay$
begin
  if not exists (
    select 1
    from public.market_candles
    where symbol = 'RESTORE'
      and time = 7200000
      and source_provider = 'legacy'
  ) then
    raise exception 'historical poll-cluster row was not restored';
  end if;

  if not exists (
    select 1
    from public.market_candles_intraday_quote_audit
    where symbol = 'RESTORE'
      and time = 7200000
      and artifact_reason = 'poll_cluster'
  ) then
    raise exception 'historical poll-cluster row was reclassified during replay';
  end if;

  if not exists (
    select 1
    from public.market_candles
    where symbol = 'CORRECTED'
      and source_provider = 'alpaca_sip'
      and volume = 100
  ) then
    raise exception 'provider correction was overwritten during replay';
  end if;

  if exists (
    select 1
    from public.market_candles
    where symbol = 'UNPROVEN'
  ) then
    raise exception 'unproven row was restored on exact replay';
  end if;
end
$assert_replay$;

select
  (select count(*) from public.market_candles where symbol = 'LEGACY_SPLIT') as legacy_split_rows,
  (select count(*) from public.market_candles where symbol = 'FRESH_SPLIT') as fresh_split_rows,
  (select count(*) from public.market_candles where symbol = 'RESTORE') as restored_rows;
