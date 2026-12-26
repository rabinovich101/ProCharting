#!/usr/bin/env bash
# The repair scripts of docs/runbooks commit only with `-v apply=1`. Every script runs as its header
# documents (psql -q, the script on stdin) against its own copy of one seeded lake, and a dump of the
# whole database before and after shows whether anything persisted. RUNBOOKS_DIR runs the same checks
# on another copy of the scripts.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
RUNBOOKS_DIR="${RUNBOOKS_DIR:-$REPO_ROOT/docs/runbooks}"
CONTAINER_NAME="procharts-runbook-apply-gate-test-${RANDOM}-$$"
trap 'docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true' EXIT
docker run --name "$CONTAINER_NAME" --env POSTGRES_PASSWORD=test-only \
  --tmpfs /var/lib/postgresql/data \
  --volume "$REPO_ROOT/infra/supabase/migrations:/migrations:ro" \
  --detach postgres:17-alpine >/dev/null
for _ in {1..30}; do
  if docker exec "$CONTAINER_NAME" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

sql() {
  local database="$1"
  shift
  docker exec -i "$CONTAINER_NAME" psql -X -U postgres -d "$database" -v ON_ERROR_STOP=1 -qAt "$@"
}

sql postgres -c 'create role anon; create role authenticated; create role service_role;'
sql postgres -c 'create database seeded_lake'
for migration in 006_market_data_candles 007_market_data_backfill_progress \
                 013_market_candles_integrity 016_market_fetch_window_claims \
                 017_market_candle_provenance 018_market_candle_revisions 019_scanner_metrics \
                 021_scanner_refresh_queue 023_market_candles_period_dedupe \
                 024_market_candles_period_unique 026_multi_asset_venues 037_data_quality \
                 049_market_candles_extended_hours_venue 050_data_quality_extended_hours_venue \
                 053_market_ingestion_history_start; do
  sql seeded_lake -f "/migrations/$migration.sql" >/dev/null 2>&1
done

# Every script finds rows to change here, and passes its own guards.
sql seeded_lake <<'SQL'
create function pg_temp.epoch_ms(at timestamptz) returns bigint language sql
  return (extract(epoch from at) * 1000)::bigint;
create function pg_temp.new_york_ms(days_ago integer, clock time) returns bigint language sql
  return pg_temp.epoch_ms(((now() at time zone 'America/New_York')::date - days_ago + clock) at time zone 'America/New_York');

-- Dot keys, the history walk of a stock without High.52W, and the scanner re-queue.
insert into public.data_quality_jobs (venue, symbol, interval, mode, cursor, next_check_at, checked_at, status)
values ('stocks', 'BRK.B', '1w', 'history', 1500000000000, '2026-01-01', '2026-01-01', 'complete'),
       ('stocks', 'WALK', '1d', 'history', 1500000000000, '2026-01-01', '2026-01-01', 'complete'),
       ('stocks', 'EPOCH', '1w', 'history', 1700000000000, '2026-01-01', '2026-01-01', 'complete'),
       ('stocks', 'SUPN', '1d', 'history', 1500000000000, '2026-01-01', '2026-01-01', 'complete');
-- Index hours: the walks of ^VIX and ^TYX are from after their release, began 20 days back and got one bar from Yahoo.
-- ^TNX's is from before it, which reached 730 days back.
insert into public.data_quality_jobs (venue, symbol, interval, mode, cursor, next_check_at, checked_at, status, result)
select venue, symbol, '1h', 'history', 1500000000000, '2026-01-01', '2026-01-01', 'healthy',
       jsonb_build_object('checked', 1, 'details', jsonb_build_object(
         'retentionStart', pg_temp.epoch_ms(now() - reach), 'start', pg_temp.epoch_ms(now() - began),
         'latestProviderTime', pg_temp.epoch_ms(now() - interval '1 day')))
  from (values ('indices', '^VIX', interval '60 days', interval '20 days'),
               ('bonds', '^TYX', interval '60 days', interval '20 days'),
               ('bonds', '^TNX', interval '730 days', interval '730 days')) as walk (venue, symbol, reach, began);
-- Index bars at old times: three walks that are through.
insert into public.data_quality_jobs (venue, symbol, interval, mode, cursor, next_check_at, checked_at, status)
values ('indices', '^VIX', '30m', 'history', 1500000000000, '2026-01-01', '2026-01-01', 'healthy'),
       ('bonds', '^TNX', '30m', 'history', 1500000000000, '2026-01-01', '2026-01-01', 'healthy'),
       ('bonds', '^TYX', '15m', 'history', 1500000000000, '2026-01-01', '2026-01-01', 'healthy');
insert into public.scanner_metrics
  (venue, symbol, interval, as_of, algo_version, candle_revision, bars, open, high, low, close, values)
values ('stocks', 'WALK', '1d', 1700000000000, 'test', 1, 1, 10, 10, 10, 10, '{"FROMLISTING": 1}');
insert into public.market_ingestion_state (venue, symbol, interval, oldest_time, history_start_time)
values ('stocks', 'WALK', '1d', 1700000000000, 1700000000000),
       ('stocks', 'EPOCH', '1w', 18000000, null),
       ('stocks', 'SUPN', '1d', 1700000000000, null);

insert into public.market_candles
  (venue, symbol, interval, time, open, high, low, close, volume, source_provider)
values
  -- The Yahoo week at the epoch that pass A deletes.
  ('stocks', 'EPOCH', '1w', 18000000, 10, 10, 10, 10, 1, 'yahoo'),
  -- A short day: SIP's last bar, and Yahoo's row at the close.
  ('stocks', 'AAPL', '30m', pg_temp.epoch_ms('2025-11-28 12:30 America/New_York'), 10, 12, 9, 11, 5, 'alpaca_sip'),
  ('stocks', 'AAPL', '30m', pg_temp.epoch_ms('2025-11-28 13:00 America/New_York'), 11, 11, 11, 11, 0, 'yahoo'),
  -- An index's last hour of that day in two rows.
  ('indices', '^GSPC', '1h', pg_temp.epoch_ms('2025-11-28 12:30 America/New_York'), 100, 103, 99, 101, 7, 'yahoo'),
  ('indices', '^GSPC', '1h', pg_temp.epoch_ms('2025-11-28 13:00 America/New_York'), 101, 104, 100, 102, 8, 'yahoo'),
  -- Hours of ^VIX ten days ago: an old one, the new one that replaces it, and an old one without a new one. The two of 30
  -- days ago lie before its walk, so the one at half past is an old one too. ^TNX's walk still waits. ^TYX has two bars at
  -- its new times where Yahoo served one, so one of them is old.
  ('indices', '^VIX', '1h', pg_temp.epoch_ms(date_trunc('hour', now() - interval '10 days')), 17, 18, 16, 17, 0, 'yahoo'),
  ('indices', '^VIX', '1h', pg_temp.epoch_ms(date_trunc('hour', now() - interval '10 days')) - 1800000, 17, 17, 16, 16, 0, 'yahoo'),
  ('indices', '^VIX', '1h', pg_temp.epoch_ms(date_trunc('hour', now() - interval '10 days')) - 7200000, 21, 22, 20, 21, 0, 'yahoo'),
  ('indices', '^VIX', '1h', pg_temp.epoch_ms(date_trunc('hour', now() - interval '30 days')), 18, 19, 17, 18, 0, 'yahoo'),
  ('indices', '^VIX', '1h', pg_temp.epoch_ms(date_trunc('hour', now() - interval '30 days')) - 1800000, 19, 19, 17, 19, 0, 'yahoo'),
  ('bonds', '^TNX', '1h', pg_temp.epoch_ms(date_trunc('hour', now() - interval '10 days')) + 1200000, 5, 5, 5, 5, 0, 'yahoo'),
  ('bonds', '^TNX', '1h', pg_temp.epoch_ms(date_trunc('hour', now() - interval '10 days')) + 1800000, 5, 5, 5, 5, 0, 'yahoo'),
  ('bonds', '^TYX', '1h', pg_temp.epoch_ms(date_trunc('hour', now() - interval '10 days')) + 1200000, 5, 5, 5, 5, 0, 'yahoo'),
  ('bonds', '^TYX', '1h', pg_temp.epoch_ms(date_trunc('hour', now() - interval '10 days')) + 1800000, 5, 5, 5, 5, 0, 'yahoo'),
  ('bonds', '^TYX', '1h', pg_temp.epoch_ms(date_trunc('hour', now() - interval '10 days')) + 4800000, 5, 5, 5, 5, 0, 'yahoo'),
  -- ^VIX's half hours ten days ago. 03:00 and 03:30 have their new bars, 04:00 only the one before it, and 16:15 is a
  -- closing quote. The 03:00 of 70 days ago is older than a walk reaches.
  ('indices', '^VIX', '30m', pg_temp.new_york_ms(10, '03:00'), 31, 31, 31, 31, 0, 'yahoo'),
  ('indices', '^VIX', '30m', pg_temp.new_york_ms(10, '03:15'), 41, 41, 41, 41, 0, 'yahoo'),
  ('indices', '^VIX', '30m', pg_temp.new_york_ms(10, '03:30'), 32, 32, 32, 32, 0, 'yahoo'),
  ('indices', '^VIX', '30m', pg_temp.new_york_ms(10, '03:45'), 42, 42, 42, 42, 0, 'yahoo'),
  ('indices', '^VIX', '30m', pg_temp.new_york_ms(10, '04:00'), 33, 33, 33, 33, 0, 'yahoo'),
  ('indices', '^VIX', '30m', pg_temp.new_york_ms(10, '16:00'), 43, 43, 43, 43, 0, 'yahoo'),
  ('indices', '^VIX', '30m', pg_temp.new_york_ms(10, '16:15'), 34, 34, 34, 34, 0, 'yahoo'),
  ('indices', '^VIX', '30m', pg_temp.new_york_ms(70, '03:00'), 35, 35, 35, 35, 0, 'yahoo'),
  -- A yield's short day: 10:30 lies across two new bars, 14:00 in the last one. ^TYX has no new bar yet.
  ('bonds', '^TNX', '30m', pg_temp.new_york_ms(10, '10:20'), 4, 4, 4, 4, 0, 'yahoo'),
  ('bonds', '^TNX', '30m', pg_temp.new_york_ms(10, '10:30'), 3, 3, 3, 3, 0, 'yahoo'),
  ('bonds', '^TNX', '30m', pg_temp.new_york_ms(10, '10:50'), 4, 4, 4, 4, 0, 'yahoo'),
  ('bonds', '^TNX', '30m', pg_temp.new_york_ms(10, '13:50'), 4, 4, 4, 4, 0, 'yahoo'),
  ('bonds', '^TNX', '30m', pg_temp.new_york_ms(10, '14:00'), 3, 3, 3, 3, 0, 'yahoo'),
  ('bonds', '^TYX', '15m', pg_temp.new_york_ms(10, '10:30'), 3, 3, 3, 3, 0, 'yahoo'),
  -- A ticker that trades today.
  ('stocks', 'SUPN', '1d', pg_temp.epoch_ms(now() - interval '1 day'), 10, 10, 10, 10, 1, 'alpaca_sip');

-- The row counts and sums of closes that the guard of the SKYD and BFLR script asks for.
insert into public.market_candles
  (venue, symbol, interval, time, open, high, low, close, volume, source_provider)
select 'stocks', symbol, interval, pg_temp.epoch_ms(newest - n * step), price, price, price, price, 100, provider
  from (values
    ('BFLR', '1M', 53, 24930.50, timestamptz '2021-12-01 05:00Z', interval '1 month', 'yahoo'),
    ('BFLR', '1d', 1110, 518579.30, timestamptz '2021-12-27 14:30Z', interval '1 day', 'yahoo'),
    ('BFLR', '1w', 231, 108591.00, timestamptz '2021-12-20 05:00Z', interval '1 week', 'yahoo'),
    ('SKYD', '1M', 13, 120.03, timestamptz '2026-09-01 04:00Z', interval '1 month', 'alpaca_sip'),
    ('SKYD', '1d', 298, 2767.87, timestamptz '2026-10-13 13:30Z', interval '1 day', 'alpaca_sip'),
    ('SKYD', '1w', 61, 567.41, timestamptz '2026-10-05 04:00Z', interval '1 week', 'alpaca_sip')
  ) as series (symbol, interval, rows, closes, newest, step, provider)
 cross join lateral generate_series(0, rows - 1) as n
 cross join lateral (
   select case when n = 0 then closes - (rows - 1) * trunc(closes / rows, 2)
               else trunc(closes / rows, 2) end as price
 ) as priced;
SQL

# The whole database. pg_dump prints a random key in its \restrict lines.
dump() {
  docker exec "$CONTAINER_NAME" pg_dump -U postgres "$1" | grep -vE '^\\(un)?restrict '
}
candles() {
  sql "$1" -c 'select * from public.market_candles order by venue, symbol, interval, time'
}
run_script() {
  local database="$1" script="$2"
  shift 2
  docker exec -i "$CONTAINER_NAME" psql -U postgres -d "$database" -q "$@" \
    < "$RUNBOOKS_DIR/$script" 2>&1
}
fresh_lake() {
  sql postgres -c 'drop database if exists lake' -c 'create database lake template seeded_lake' 2>/dev/null
}

seeded_dump="$(dump seeded_lake)"
seeded_candles="$(candles seeded_lake)"
failures=0
fail() {
  printf 'FAIL %s\n' "$1" >&2
  failures=$((failures + 1))
}

# check <script> <query that is true once every stage has committed> [other psql variables]
check() {
  local script="$1" is_applied="$2" value output label
  shift 2
  for value in missing '' 0 false true on yes 01 ' 1' '1 ' 2 invalid "1' or '1' = '1"; do
    fresh_lake
    label="$script $* apply=[$value]"
    if [[ "$value" == missing ]]; then
      output="$(run_script lake "$script" "$@")" || fail "$label: $output"
    else
      output="$(run_script lake "$script" "$@" -v "apply=$value")" || fail "$label: $output"
    fi
    # A run that found nothing to change would prove nothing.
    [[ "$output" == *'1 row'* || "$output" == *' rows)'* ]] || fail "$label: no rows reported"
    [[ "$(dump lake)" == "$seeded_dump" ]] || fail "$label: writes persisted"
  done
  # The scripts' own variable, set from outside, must not commit either.
  fresh_lake
  label="$script $* is_apply_confirmed=[true]"
  output="$(run_script lake "$script" "$@" -v is_apply_confirmed=true)" || fail "$label: $output"
  [[ "$(dump lake)" == "$seeded_dump" ]] || fail "$label: writes persisted"
  fresh_lake
  label="$script $* apply=[1]"
  output="$(run_script lake "$script" "$@" -v apply=1)" || fail "$label: $output"
  [[ "$(sql lake -c "select $is_applied")" == t ]] || fail "$label: not every stage persisted"
  printf 'checked %s %s\n' "$script" "$*"
}

# The undo in a script's header, run as it stands there.
check_undo() {
  local script="$1" undo
  undo="$(sed -n '/^-- 3\. Undo/,/^\\set ON_ERROR_STOP/p' "$RUNBOOKS_DIR/$script" | sed -n 's/^--      //p')"
  [[ -n "$undo" && "$(candles lake)" != "$seeded_candles" ]] || fail "$script: no undo to check"
  sql lake <<<"$undo" >/dev/null
  [[ "$(candles lake)" == "$seeded_candles" ]] || fail "$script: the undo did not restore the candles"
}

# The copy a script keeps in procharting_internal holds the rows as they were.
check_copy() {
  local script="$1" symbols="$2" columns='venue, symbol, interval, time, open, high, low, close, volume, ingested_at, source_provider'
  local kept stored
  kept="$(sql lake -c "select $columns from procharting_internal.reused_ticker_candles order by 1, 2, 3, 4")"
  stored="$(sql seeded_lake -c "select $columns from public.market_candles where symbol in ($symbols) order by 1, 2, 3, 4")"
  [[ -n "$kept" && "$kept" == "$stored" ]] || fail "$script: the copy differs from the seeded rows"
}

jobs='from public.data_quality_jobs where'
check 2026-09-28-dot-key-weekly-audit-reset.sql \
  "exists (select 1 $jobs symbol = 'BRK.B' and cursor is null and next_check_at = to_timestamp(0))"
# Pass A has two stages that commit on their own, pass B one.
check 2026-10-19-yahoo-1wk-year-start-repair.sql \
  "exists (select 1 $jobs symbol = 'EPOCH' and cursor = 1791849600000 and next_check_at = to_timestamp(0))
   and not exists (select 1 from public.market_candles where symbol = 'EPOCH')"
check 2026-10-19-yahoo-1wk-year-start-repair.sql \
  "exists (select 1 $jobs symbol = 'EPOCH' and cursor = 94694400000 and next_check_at = to_timestamp(0))" \
  -v deep=1
check 2026-11-15-history-walk-restart.sql \
  "exists (select 1 $jobs symbol = 'WALK' and cursor is null and priority_until > now())"
check 2026-11-17-scanner-period-bars-requeue.sql \
  "exists (select 1 from public.scanner_refresh_queue where symbol = 'WALK' and interval = '1d')"
check 2026-12-23-early-close-bars-quarantine.sql \
  "(select count(*) = 1 from public.market_candles where symbol = 'AAPL')
   and exists (select 1 from public.market_candles_quarantine where symbol = 'AAPL')"
check_undo 2026-12-23-early-close-bars-quarantine.sql
check 2026-12-23-skyd-bflr-price-restore.sql \
  "(select max(close) < 10 from public.market_candles where symbol = 'BFLR')
   and (select count(*) = 1766 from procharting_internal.reused_ticker_candles)"
check_copy 2026-12-23-skyd-bflr-price-restore.sql "'SKYD', 'BFLR'"
check 2026-12-24-early-close-index-hour-rekey.sql \
  "(select count(*) = 1 and max(close) = 102 and max(volume) = 15 from public.market_candles where symbol = '^GSPC')
   and (select count(*) = 2 from public.market_candles_quarantine where symbol = '^GSPC')"
check_undo 2026-12-24-early-close-index-hour-rekey.sql
check 2026-12-26-overlapping-index-hours.sql \
  "(select count(*) = 4 and max(close) = 21 and min(close) = 16 from public.market_candles where symbol = '^VIX' and interval = '1h')
   and (select count(*) = 2 from public.market_candles where symbol = '^TNX' and interval = '1h')
   and (select count(*) = 3 from public.market_candles where symbol = '^TYX' and interval = '1h')
   and (select count(*) = 1 and max(close) = 17 from public.market_candles_quarantine where symbol in ('^VIX', '^TNX', '^TYX'))
   and exists (select 1 $jobs symbol = '^TNX' and cursor is null and priority_until > now())
   and not exists (select 1 $jobs symbol = '^VIX' and cursor is null)"
check_undo 2026-12-26-overlapping-index-hours.sql
check 2026-12-26-index-bars-at-old-times.sql \
  "(select array_agg(close order by close) = '{33,35,41,42,43}' from public.market_candles where symbol = '^VIX' and interval = '30m')
   and (select array_agg(close order by close) = '{31,32,34}' from public.market_candles_quarantine where symbol = '^VIX')
   and (select array_agg(close) = '{4,4,4}' from public.market_candles where symbol = '^TNX' and interval = '30m')
   and (select count(*) = 1 from public.market_candles where symbol = '^TYX' and interval = '15m')
   and (select count(*) = 2 $jobs cursor is null and priority_until > now()
           and (symbol, interval) in (('^VIX', '30m'), ('^TYX', '15m')))
   and (select count(*) = 2 $jobs cursor is null)"
check_undo 2026-12-26-index-bars-at-old-times.sql
check reused-ticker-series-reset.sql \
  "not exists (select 1 from public.market_candles where symbol = 'SUPN')
   and not exists (select 1 from public.market_ingestion_state where symbol = 'SUPN')
   and exists (select 1 $jobs symbol = 'SUPN' and cursor is null)" \
  -v symbol=SUPN
check_copy reused-ticker-series-reset.sql "'SUPN'"

if (( failures > 0 )); then
  printf 'runbook-apply-gate: %s checks failed\n' "$failures" >&2
  exit 1
fi
printf 'runbook-apply-gate: 10 scripts, 12 gates: only apply=1 persists; the undo and the copies restore\n'
