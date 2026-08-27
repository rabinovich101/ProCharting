-- Remove Yahoo intraday live-quote observations that were persisted as candles.
--
-- POST-MARKET-DATA MIGRATION: deploy the market-data build containing
-- `omitYahooIntradayLiveQuote` before applying this file. The provider fix
-- prevents a still-running poller from recreating rows after this one-time sweep.
--
-- Yahoo appends an active quote keyed by `regularMarketTime` to 1m/5m/15m/30m/
-- 60m chart responses. That key is the last-trade clock, not a candle start, so
-- every poll previously inserted a new primary key. Stored rows no longer carry
-- the response metadata needed by the ingest predicate. The cleanup is therefore
-- deliberately conservative: only Yahoo/legacy rows with flat OHLC, exactly zero
-- volume, and a timestamp outside every phase established by non-flat candles
-- from any provider are removed. A known-phase row is ambiguous without the
-- original response metadata, so it survives even when a proven artifact is
-- nearby. If the earlier migration draft already removed such a row as
-- `poll_cluster`, this final replay
-- restores it without overwriting any provider correction at the same key.

begin;

-- This is a data repair, not an open-ended maintenance transaction. Fail fast
-- on a conflicting writer and release the transaction even if its psql client
-- disappears, rather than surviving the deployment job that launched it.
set local lock_timeout = '5s';
set local statement_timeout = '10min';
set local idle_in_transaction_session_timeout = '30s';

create table if not exists public.market_candles_intraday_quote_audit (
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
  canonical_phases bigint[],
  interval_ms bigint not null,
  artifact_reason text,
  phase_recheck_required boolean not null default false,
  removed_at timestamptz not null default now(),
  constraint market_candles_intraday_quote_audit_pk
    primary key (venue, symbol, interval, time)
);

-- Keep a rerun compatible with the earlier audit-table draft, which did not
-- have artifact_reason yet. Rows from that off-phase-only draft get the only
-- reason this final migration can prove from persisted data.
alter table public.market_candles_intraday_quote_audit
  add column if not exists artifact_reason text;

alter table public.market_candles_intraday_quote_audit
  add column if not exists canonical_phases bigint[];

-- Rows that predate this marker may have been removed by a draft that knew only
-- one phase per series. Remember them so replay can restore a row when the live
-- non-flat series now proves that its timestamp belongs to another valid phase.
alter table public.market_candles_intraday_quote_audit
  add column if not exists phase_recheck_required boolean;

update public.market_candles_intraday_quote_audit
set phase_recheck_required = true
where phase_recheck_required is null;

update public.market_candles_intraday_quote_audit
set artifact_reason = 'off_phase'
where artifact_reason is null;

update public.market_candles_intraday_quote_audit
set canonical_phases = array[canonical_phase]
where canonical_phases is null;

alter table public.market_candles_intraday_quote_audit
  alter column artifact_reason set not null;

alter table public.market_candles_intraday_quote_audit
  alter column canonical_phases set not null;

alter table public.market_candles_intraday_quote_audit
  alter column phase_recheck_required set default false;

alter table public.market_candles_intraday_quote_audit
  alter column phase_recheck_required set not null;

alter table public.market_candles_intraday_quote_audit
  drop constraint if exists market_candles_intraday_quote_audit_reason;

alter table public.market_candles_intraday_quote_audit
  add constraint market_candles_intraday_quote_audit_reason
    check (artifact_reason in ('off_phase', 'poll_cluster'));

with recheck_series as materialized (
  select distinct
    audit.venue,
    audit.symbol,
    audit.interval,
    audit.interval_ms
  from public.market_candles_intraday_quote_audit as audit
  where audit.phase_recheck_required
), current_series_phases as materialized (
  select
    series.venue,
    series.symbol,
    series.interval,
    series.interval_ms,
    array_agg(
      distinct mod(candle.time, series.interval_ms)
      order by mod(candle.time, series.interval_ms)
    ) as canonical_phases
  from recheck_series as series
  join public.market_candles as candle
    on candle.venue = series.venue
   and candle.symbol = series.symbol
   and candle.interval = series.interval
  where not (
      candle.volume = 0 and
      candle.open = candle.high and
      candle.open = candle.low and
      candle.open = candle.close
    )
  group by
    series.venue,
    series.symbol,
    series.interval,
    series.interval_ms
)
insert into public.market_candles (
  venue,
  symbol,
  interval,
  time,
  open,
  high,
  low,
  close,
  volume,
  source_provider,
  ingested_at
)
select
  venue,
  symbol,
  interval,
  time,
  open,
  high,
  low,
  close,
  volume,
  source_provider,
  ingested_at
from public.market_candles_intraday_quote_audit as audit
where (
    audit.artifact_reason = 'poll_cluster'
    and mod(audit.time, audit.interval_ms) = any(audit.canonical_phases)
  )
  or (
    audit.phase_recheck_required
    and exists (
    select 1
    from current_series_phases as phases
    where phases.venue = audit.venue
      and phases.symbol = audit.symbol
      and phases.interval = audit.interval
      and mod(audit.time, phases.interval_ms) = any(phases.canonical_phases)
    )
  )
on conflict (venue, symbol, interval, time) do nothing;

comment on table public.market_candles_intraday_quote_audit is
  'Audit and recovery copies evaluated by migration 025; fresh off_phase rows are removed, while marked legacy rows may be restored.';
comment on column public.market_candles_intraday_quote_audit.canonical_phase is
  'Backward-compatible representative phase; see canonical_phases and phase_recheck_required.';
comment on column public.market_candles_intraday_quote_audit.canonical_phases is
  'Observed time phases from non-flat candles; inherited pre-marker rows may retain only the draft scalar phase.';
comment on column public.market_candles_intraday_quote_audit.artifact_reason is
  'off_phase is proven for fresh rows; phase_recheck_required marks inherited draft rows. poll_cluster is a restored historical classification.';
comment on column public.market_candles_intraday_quote_audit.phase_recheck_required is
  'True only for rows inherited from a pre-marker migration draft and eligible for multi-phase replay reconciliation.';

alter table public.market_candles_intraday_quote_audit enable row level security;

revoke all on public.market_candles_intraday_quote_audit from public;
revoke all on public.market_candles_intraday_quote_audit from anon;
revoke all on public.market_candles_intraday_quote_audit from authenticated;

grant select, insert, update on public.market_candles_intraday_quote_audit to service_role;

with interval_widths(interval, interval_ms) as (
  values
    ('1m'::text, 60000::bigint),
    ('5m'::text, 300000::bigint),
    ('15m'::text, 900000::bigint),
    ('30m'::text, 1800000::bigint),
    ('1h'::text, 3600000::bigint)
), candidates as materialized (
  select
    candle.*,
    widths.interval_ms
  from public.market_candles as candle
  join interval_widths as widths on widths.interval = candle.interval
  where candle.source_provider in ('yahoo', 'legacy')
    and candle.interval in ('1m', '5m', '15m', '30m', '1h')
    and candle.volume = 0
    and candle.open = candle.high
    and candle.open = candle.low
    and candle.open = candle.close
), candidate_series as materialized (
  select distinct
    candidate.venue,
    candidate.symbol,
    candidate.interval,
    candidate.interval_ms
  from candidates as candidate
), series_phases as materialized (
  select
    series.venue,
    series.symbol,
    series.interval,
    series.interval_ms,
    array_agg(
      distinct mod(candle.time, series.interval_ms)
      order by mod(candle.time, series.interval_ms)
    ) as canonical_phases
  from candidate_series as series
  join public.market_candles as candle
    on candle.venue = series.venue
   and candle.symbol = series.symbol
   and candle.interval = series.interval
  where not (
      candle.volume = 0 and
      candle.open = candle.high and
      candle.open = candle.low and
      candle.open = candle.close
    )
  group by
    series.venue,
    series.symbol,
    series.interval,
    series.interval_ms
), artifacts as materialized (
  select
    candidate.venue,
    candidate.symbol,
    candidate.interval,
    candidate.time,
    candidate.open,
    candidate.high,
    candidate.low,
    candidate.close,
    candidate.volume,
    candidate.source_provider,
    candidate.ingested_at,
    phases.canonical_phases[1] as canonical_phase,
    phases.canonical_phases,
    phases.interval_ms,
    'off_phase'::text as artifact_reason
  from candidates as candidate
  join series_phases as phases
    on phases.venue = candidate.venue
   and phases.symbol = candidate.symbol
   and phases.interval = candidate.interval
  where not (mod(candidate.time, phases.interval_ms) = any(phases.canonical_phases))
    and not exists (
      select 1
      from public.market_candles_intraday_quote_audit as audit
      where audit.venue = candidate.venue
        and audit.symbol = candidate.symbol
        and audit.interval = candidate.interval
        and audit.time = candidate.time
        and audit.artifact_reason = 'poll_cluster'
    )
), deleted as (
  delete from public.market_candles as candle
  using artifacts as artifact
  where candle.venue = artifact.venue
    and candle.symbol = artifact.symbol
    and candle.interval = artifact.interval
    and candle.time = artifact.time
    and candle.source_provider = artifact.source_provider
    and candle.open = artifact.open
    and candle.high = artifact.high
    and candle.low = artifact.low
    and candle.close = artifact.close
    and candle.volume = artifact.volume
    and candle.ingested_at = artifact.ingested_at
  returning
    candle.venue,
    candle.symbol,
    candle.interval,
    candle.time,
    candle.open,
    candle.high,
    candle.low,
    candle.close,
    candle.volume,
    candle.source_provider,
    candle.ingested_at,
    artifact.canonical_phase,
    artifact.canonical_phases,
    artifact.interval_ms,
    artifact.artifact_reason,
    false as phase_recheck_required
)
insert into public.market_candles_intraday_quote_audit (
  venue,
  symbol,
  interval,
  time,
  open,
  high,
  low,
  close,
  volume,
  source_provider,
  ingested_at,
  canonical_phase,
  canonical_phases,
  interval_ms,
  artifact_reason,
  phase_recheck_required
)
select
  venue,
  symbol,
  interval,
  time,
  open,
  high,
  low,
  close,
  volume,
  source_provider,
  ingested_at,
  canonical_phase,
  canonical_phases,
  interval_ms,
  artifact_reason,
  phase_recheck_required
from deleted
on conflict (venue, symbol, interval, time) do update set
  open = excluded.open,
  high = excluded.high,
  low = excluded.low,
  close = excluded.close,
  volume = excluded.volume,
  source_provider = excluded.source_provider,
  ingested_at = excluded.ingested_at,
  canonical_phase = excluded.canonical_phase,
  canonical_phases = excluded.canonical_phases,
  interval_ms = excluded.interval_ms,
  artifact_reason = excluded.artifact_reason,
  phase_recheck_required = excluded.phase_recheck_required,
  removed_at = now();

commit;

-- Post-condition: every exact row version freshly proven off-phase is absent.
-- Historical poll_cluster and phase_recheck_required rows are recovery records
-- and may intentionally coexist with their audit copy.
--
-- select audit.venue, audit.symbol, audit.interval, audit.time
-- from public.market_candles_intraday_quote_audit as audit
-- join public.market_candles as candle
--   on candle.venue = audit.venue
--  and candle.symbol = audit.symbol
--  and candle.interval = audit.interval
--  and candle.time = audit.time
--  and candle.source_provider = audit.source_provider
--  and candle.open = audit.open
--  and candle.high = audit.high
--  and candle.low = audit.low
--  and candle.close = audit.close
--  and candle.volume = audit.volume
--  and candle.ingested_at = audit.ingested_at
-- where audit.artifact_reason = 'off_phase'
--   and not audit.phase_recheck_required;
