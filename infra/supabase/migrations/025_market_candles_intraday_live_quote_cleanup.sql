-- Remove Yahoo intraday live-quote observations that were persisted as candles.
--
-- DEPLOYMENT ORDER: deploy the market-data build containing
-- `omitYahooIntradayLiveQuote` before applying this migration. The provider fix
-- prevents a still-running poller from recreating rows after this one-time sweep.
--
-- Yahoo appends an active quote keyed by `regularMarketTime` to 1m/5m/15m/30m/
-- 60m chart responses. That key is the last-trade clock, not a candle start, so
-- every poll previously inserted a new primary key. Stored rows no longer carry
-- the response metadata needed by the ingest predicate. The cleanup is therefore
-- deliberately conservative: only Yahoo/legacy rows with flat OHLC, exactly zero
-- volume, and a timestamp outside every phase established by real Yahoo/legacy
-- bars are removed. A known-phase row is ambiguous without the original response
-- metadata, so it survives even when a proven artifact is nearby. If the earlier
-- migration draft already removed such a row as `poll_cluster`, this final replay
-- restores it without overwriting any provider correction at the same key.

begin;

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

with interval_widths(interval, interval_ms) as (
  values
    ('1m'::text, 60000::bigint),
    ('5m'::text, 300000::bigint),
    ('15m'::text, 900000::bigint),
    ('30m'::text, 1800000::bigint),
    ('1h'::text, 3600000::bigint)
), current_series_phases as (
  select
    candle.venue,
    candle.symbol,
    candle.interval,
    widths.interval_ms,
    array_agg(distinct mod(candle.time, widths.interval_ms)) as canonical_phases
  from public.market_candles as candle
  join interval_widths as widths on widths.interval = candle.interval
  where candle.source_provider in ('yahoo', 'legacy')
    and not (
      candle.volume = 0 and
      candle.open = candle.high and
      candle.open = candle.low and
      candle.open = candle.close
    )
  group by
    candle.venue,
    candle.symbol,
    candle.interval,
    widths.interval_ms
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
  'Audit copy of proven Yahoo intraday live-quote observations removed by migration 025.';
comment on column public.market_candles_intraday_quote_audit.canonical_phase is
  'Backward-compatible representative phase; see canonical_phases for the complete observed set.';
comment on column public.market_candles_intraday_quote_audit.canonical_phases is
  'Every time modulo interval_ms observed among non-flat Yahoo/legacy candles when the row was removed.';
comment on column public.market_candles_intraday_quote_audit.artifact_reason is
  'off_phase is a proven synthetic row; poll_cluster is a historical earlier-draft classification restored by this migration.';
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
), series_phases as (
  select
    candle.venue,
    candle.symbol,
    candle.interval,
    widths.interval_ms,
    array_agg(
      distinct mod(candle.time, widths.interval_ms)
      order by mod(candle.time, widths.interval_ms)
    ) as canonical_phases
  from public.market_candles as candle
  join interval_widths as widths on widths.interval = candle.interval
  where candle.source_provider in ('yahoo', 'legacy')
    and not (
      candle.volume = 0 and
      candle.open = candle.high and
      candle.open = candle.low and
      candle.open = candle.close
    )
  group by
    candle.venue,
    candle.symbol,
    candle.interval,
    widths.interval_ms
), artifacts as materialized (
  select
    candle.*,
    phases.canonical_phases[1] as canonical_phase,
    phases.canonical_phases,
    phases.interval_ms,
    'off_phase'::text as artifact_reason
  from public.market_candles as candle
  join series_phases as phases
    on phases.venue = candle.venue
   and phases.symbol = candle.symbol
   and phases.interval = candle.interval
  where candle.source_provider in ('yahoo', 'legacy')
    and candle.volume = 0
    and candle.open = candle.high
    and candle.open = candle.low
    and candle.open = candle.close
    and not (mod(candle.time, phases.interval_ms) = any(phases.canonical_phases))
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

-- Post-condition: every exact row version audited by this migration was removed.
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
--  and candle.ingested_at = audit.ingested_at;
