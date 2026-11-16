-- Weekly scanner coverage gap: which stocks hold a daily scanner row but no weekly one, and why.
--
-- Read-only. Every market_candles read is keyed by (venue, symbol, interval) through a lateral
-- join, so nothing scans the lake by venue and interval alone. The gap set is the exact
-- population of the scan warning: daily rows at a v14-compatible version whose symbol has no
-- compatible 1w row (services/scanner/src/rows.ts loadScannerTechnicals, scan.ts
-- snapshotConditionCoverage).
--
-- Run from the repository root:
--   ssh procharts 'cd /home/ooo/procharts-supabase/runtime && docker compose exec -T db psql -U postgres -d postgres -q --csv -v ON_ERROR_STOP=1' \
--     < docs/runbooks/scanner-weekly-coverage-gap.sql > weekly-coverage-gap.csv
--
-- Buckets: A key-twin-has-weekly, B weekly-row-incompatible-version, C lake-weekly-snapshot-queued
-- and D lake-weekly-no-snapshot are code defects; E no-weekly-audit-job is a discovery defect;
-- F weekly-audit-never-ran is queue backlog; G provider-verified-empty and H provider-unavailable
-- are provider coverage (check a dot key's Yahoo spelling before accepting either).

begin transaction read only;
set local statement_timeout = '60s';
set local lock_timeout = '3s';

with compatible(version) as (
  select unnest(array[
    'scanner-v14', 'scanner-v13', 'scanner-v12', 'scanner-v11', 'scanner-v10', 'scanner-v9',
    'scanner-v8', 'scanner-v7', 'scanner-v6', 'scanner-v5', 'scanner-v4', 'scanner-v3'
  ])
),
gap as (
  select daily.symbol, daily.as_of as daily_as_of, daily.bars as daily_bars
    from public.scanner_metrics as daily
   where daily.venue = 'stocks'
     and daily.interval = '1d'
     and daily.algo_version in (select version from compatible)
     and not exists (
       select 1
         from public.scanner_metrics as weekly
        where weekly.venue = 'stocks'
          and weekly.interval = '1w'
          and weekly.symbol = daily.symbol
          and weekly.algo_version in (select version from compatible)
     )
),
detail as (
  select gap.symbol,
         to_timestamp(gap.daily_as_of / 1000.0)::date as daily_last_bar,
         gap.daily_bars as daily_bars_capped,
         lake.weekly_candles,
         to_timestamp(lake.weekly_last / 1000.0)::date as weekly_last_bar,
         any_weekly_row.algo_version as weekly_row_version,
         state.updated_at as weekly_ingestion_updated,
         tail.status as tail_status,
         tail.attempts as tail_attempts,
         tail.checked_at as tail_checked,
         tail.next_check_at as tail_due,
         tail.result -> 'details' ->> 'reason' as tail_reason,
         history.status as history_status,
         history.attempts as history_attempts,
         history.checked_at as history_checked,
         history.next_check_at as history_due,
         history.result -> 'details' ->> 'reason' as history_reason,
         queue.enqueued_at as queue_enqueued,
         queue.last_error as queue_error,
         directory.exchange,
         directory.instrument_type,
         twin.symbol as twin_with_weekly
    from gap
    cross join lateral (
      select count(*) as weekly_candles, max(candle.time) as weekly_last
        from public.market_candles as candle
       where candle.venue = 'stocks' and candle.symbol = gap.symbol and candle.interval = '1w'
    ) as lake
    left join public.scanner_metrics as any_weekly_row
      on any_weekly_row.venue = 'stocks'
     and any_weekly_row.symbol = gap.symbol
     and any_weekly_row.interval = '1w'
    left join public.market_ingestion_state as state
      on state.venue = 'stocks' and state.symbol = gap.symbol and state.interval = '1w'
    left join public.data_quality_jobs as tail
      on tail.venue = 'stocks' and tail.symbol = gap.symbol
     and tail.interval = '1w' and tail.mode = 'tail'
    left join public.data_quality_jobs as history
      on history.venue = 'stocks' and history.symbol = gap.symbol
     and history.interval = '1w' and history.mode = 'history'
    left join public.scanner_refresh_queue as queue
      on queue.venue = 'stocks' and queue.symbol = gap.symbol and queue.interval = '1w'
    -- The directory keys class shares by TradingView's dot form; the lake may hold the hyphen form.
    left join lateral (
      select entry.exchange, entry.instrument_type
        from public.symbol_directory as entry
       where entry.symbol in (gap.symbol, translate(gap.symbol, '-', '.'))
       order by entry.symbol = gap.symbol desc
       limit 1
    ) as directory on true
    left join lateral (
      select other.symbol
        from public.scanner_metrics as other
       where other.venue = 'stocks'
         and other.interval = '1w'
         and other.symbol in (translate(gap.symbol, '.', '-'), translate(gap.symbol, '-', '.'))
         and other.symbol <> gap.symbol
       limit 1
    ) as twin on true
),
bucketed as (
  select case
           when twin_with_weekly is not null then 'A key-twin-has-weekly'
           when weekly_row_version is not null then 'B weekly-row-incompatible-version'
           when weekly_candles > 0 and queue_enqueued is not null then 'C lake-weekly-snapshot-queued'
           when weekly_candles > 0 then 'D lake-weekly-no-snapshot'
           when tail_status is null and history_status is null then 'E no-weekly-audit-job'
           when tail_checked is null and history_checked is null then 'F weekly-audit-never-ran'
           when history_reason = 'verified-empty-history' then 'G provider-verified-empty'
           when tail_status in ('unavailable', 'unresolved')
             or history_status in ('unavailable', 'unresolved') then 'H provider-unavailable'
           else 'I other'
         end as bucket,
         daily_last_bar < current_date - 30 as daily_stale_30d,
         detail.*
    from detail
)
select count(*) over () as gap_total,
       count(*) over (partition by bucket) as bucket_total,
       bucketed.*
  from bucketed
 order by bucket, daily_stale_30d, symbol;

rollback;
