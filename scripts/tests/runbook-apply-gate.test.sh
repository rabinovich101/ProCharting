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
-- Index bars at old times: three walks that are through, and another repair's backup of a bar of ^IRX.
insert into public.data_quality_jobs (venue, symbol, interval, mode, cursor, next_check_at, checked_at, status)
values ('indices', '^VIX', '30m', 'history', 1500000000000, '2026-01-01', '2026-01-01', 'healthy'),
       ('bonds', '^TNX', '30m', 'history', 1500000000000, '2026-01-01', '2026-01-01', 'healthy'),
       ('bonds', '^TYX', '15m', 'history', 1500000000000, '2026-01-01', '2026-01-01', 'healthy');
insert into public.market_candles_quarantine
  (venue, symbol, interval, time, open, high, low, close, volume, ingested_at, quarantine_reason)
values ('bonds', '^IRX', '30m', pg_temp.new_york_ms(10, '10:30'), 9, 9, 9, 9, 0, '2026-01-01', 'of another repair');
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
  -- An old bar on the full hour between SIP's on the half hour.
  ('stocks', 'LMT', '1h', pg_temp.epoch_ms('2021-03-05 09:30 America/New_York'), 338, 340, 336, 339, 9, 'alpaca_sip'),
  ('stocks', 'LMT', '1h', pg_temp.epoch_ms('2021-03-05 10:00 America/New_York'), 289, 290, 288, 289, 1, 'legacy'),
  -- An index's last hour of that short day in two rows.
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
  -- ^VIX's half hours ten days ago. 03:00 and 03:30 have new bars at their times, but the check verified only 03:00. 04:00
  -- has only the one before it, and 16:15 is a closing quote. The 03:00 of 70 days ago is older than a walk reaches.
  ('indices', '^VIX', '30m', pg_temp.new_york_ms(10, '03:00'), 31, 31, 31, 31, 0, 'yahoo'),
  ('indices', '^VIX', '30m', pg_temp.new_york_ms(10, '03:15'), 41, 41, 41, 41, 0, 'yahoo'),
  ('indices', '^VIX', '30m', pg_temp.new_york_ms(10, '03:30'), 32, 32, 32, 32, 0, 'yahoo'),
  ('indices', '^VIX', '30m', pg_temp.new_york_ms(10, '03:45'), 42, 42, 42, 42, 0, 'yahoo'),
  ('indices', '^VIX', '30m', pg_temp.new_york_ms(10, '04:00'), 33, 33, 33, 33, 0, 'yahoo'),
  ('indices', '^VIX', '30m', pg_temp.new_york_ms(10, '16:00'), 43, 43, 43, 43, 0, 'yahoo'),
  ('indices', '^VIX', '30m', pg_temp.new_york_ms(10, '16:15'), 34, 34, 34, 34, 0, 'yahoo'),
  ('indices', '^VIX', '30m', pg_temp.new_york_ms(70, '03:00'), 35, 35, 35, 35, 0, 'yahoo'),
  -- A yield's short day: 10:30 lies across two new bars, 14:00 in the last one, which has changed since the check. ^TYX has
  -- no new bar yet. ^IRX has them, but its place in the quarantine table is taken.
  ('bonds', '^TNX', '30m', pg_temp.new_york_ms(10, '10:20'), 4, 4, 4, 4, 0, 'yahoo'),
  ('bonds', '^TNX', '30m', pg_temp.new_york_ms(10, '10:30'), 3, 3, 3, 3, 0, 'yahoo'),
  ('bonds', '^TNX', '30m', pg_temp.new_york_ms(10, '10:50'), 4, 4, 4, 4, 0, 'yahoo'),
  ('bonds', '^TNX', '30m', pg_temp.new_york_ms(10, '13:50'), 4, 4, 4, 4, 0, 'yahoo'),
  ('bonds', '^TNX', '30m', pg_temp.new_york_ms(10, '14:00'), 3, 3, 3, 3, 0, 'yahoo'),
  ('bonds', '^TYX', '15m', pg_temp.new_york_ms(10, '10:30'), 3, 3, 3, 3, 0, 'yahoo'),
  ('bonds', '^IRX', '30m', pg_temp.new_york_ms(10, '10:20'), 4, 4, 4, 4, 0, 'yahoo'),
  ('bonds', '^IRX', '30m', pg_temp.new_york_ms(10, '10:30'), 3, 3, 3, 3, 0, 'yahoo'),
  ('bonds', '^IRX', '30m', pg_temp.new_york_ms(10, '10:50'), 4, 4, 4, 4, 0, 'yahoo'),
  -- The short 2026-12-24: new bars on `15m` and `30m`, and bars of other intervals at the same time.
  ('bonds', '^FVX', '15m', pg_temp.epoch_ms('2026-12-24 10:35 America/New_York'), 51, 51, 51, 51, 0, 'yahoo'),
  ('bonds', '^FVX', '30m', pg_temp.epoch_ms('2026-12-24 10:20 America/New_York'), 52, 52, 52, 52, 0, 'yahoo'),
  ('bonds', '^FVX', '5m', pg_temp.epoch_ms('2026-12-24 10:20 America/New_York'), 5, 5, 5, 5, 0, 'yahoo'),
  ('bonds', '^FVX', '1h', pg_temp.epoch_ms('2026-12-24 10:20 America/New_York'), 5, 5, 5, 5, 0, 'yahoo'),
  ('bonds', '^FVX', '30m', pg_temp.epoch_ms('2026-12-23 10:20 America/New_York'), 5, 5, 5, 5, 0, 'yahoo'),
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

# DV as production held it on 2026-12-26: 185 sessions without a trade before its listing, and the month
# built from them.
sql seeded_lake <<'SQL'
insert into public.market_candles
  (venue, symbol, interval, time, open, high, low, close, volume, source_provider)
select 'stocks', 'DV', '1d', (extract(epoch from (day + time '09:30') at time zone 'America/New_York') * 1000)::bigint,
       36.9, 36.9, 36.9, 36.9, 0, 'alpaca_sip'
  from (select generate_series('2020-07-27'::timestamp, '2021-04-20', '1 day')::date as day) as days
 where extract(isodow from day) < 6
   and day not in ('2020-09-07', '2020-11-26', '2020-12-25', '2021-01-01', '2021-01-18', '2021-02-15', '2021-04-02');
insert into public.market_candles
  (venue, symbol, interval, time, open, high, low, close, volume, source_provider)
values ('stocks', 'DV', '1d', 1619011800000, 35, 38.28, 33.04, 36, 10126634, 'alpaca_sip'),
       ('stocks', 'DV', '1w', 1618804800000, 35, 38.28, 33.04, 34.24, 12060094, 'alpaca_sip'),
       ('stocks', 'DV', '1M', 1617249600000, 36.9, 38.28, 31.43, 35.21, 14214829, 'alpaca_sip');
insert into public.market_ingestion_state (venue, symbol, interval, oldest_time)
values ('stocks', 'DV', '1d', 1595856600000);
insert into public.data_quality_jobs (venue, symbol, interval, mode, cursor, next_check_at, checked_at, status)
values ('stocks', 'DV', '1d', 'history', 1515131222756, '2026-01-01', '2026-01-01', 'healthy');
SQL

# The whole database. pg_dump prints a random key in its \restrict lines.
dump() {
  docker exec "$CONTAINER_NAME" pg_dump -U postgres "$1" | grep -vE '^\\(un)?restrict '
}
candles() {
  sql "$1" -c 'select * from public.market_candles order by venue, symbol, interval, time'
}
# What comes before a script on stdin, if anything.
preamble=''
run_script() {
  local database="$1" script="$2"
  shift 2
  { printf '%s' "$preamble"; cat "$RUNBOOKS_DIR/$script"; } |
    docker exec -i "$CONTAINER_NAME" psql -U postgres -d "$database" -q "$@" 2>&1
}
# The state each run starts from.
template=seeded_lake
fresh_lake() {
  sql postgres -c 'drop database if exists lake' -c "create database lake template $template" 2>/dev/null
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
  undo="$(sed -nE '/^-- 3\. Undo/,/^(-- 4\.|\\set ON_ERROR_STOP)/p' "$RUNBOOKS_DIR/$script" | sed -n 's/^--      //p')"
  [[ -n "$undo" && "$(candles lake)" != "$seeded_candles" ]] || fail "$script: no undo to check"
  sql lake <<<"$undo" >/dev/null
  [[ "$(candles lake)" == "$seeded_candles" ]] || fail "$script: the undo did not restore the candles"
}

# The SQL in a script's header for going back to the release before, after the undo: of the seeded candles only those with one of
# these closes are gone.
check_way_back() {
  local script="$1" closes="$2" way_back expected
  way_back="$(sed -nE '/^-- 4\./,/^\\set ON_ERROR_STOP/p' "$RUNBOOKS_DIR/$script" | sed -n 's/^--      //p')"
  [[ -n "$way_back" ]] || fail "$script: no way back to check"
  sql lake <<<"$way_back" >/dev/null
  expected="$(sql seeded_lake -c "select * from public.market_candles where close not in ($closes) order by venue, symbol, interval, time")"
  [[ "$expected" != "$seeded_candles" && "$(candles lake)" == "$expected" ]] || fail "$script: the way back took out other candles"
}

# Old bars of ten days ago as scripts/verify-index-bars-at-old-times.mjs would have verified them, each with its new bars. That of
# 14:00 had another close then, and 04:00 is listed without one, which the check never does.
select_verified_bars() {
  sql seeded_lake <<'SQL'
with bars as (
  select *, to_char(to_timestamp(time / 1000) at time zone 'America/New_York', 'HH24:MI') as clock
    from public.market_candles where interval = '30m' and symbol like '^%' and time > extract(epoch from now() - interval '20 days') * 1000
)
select json_agg(json_build_object('venue', bar.venue, 'symbol', bar.symbol, 'interval', bar.interval, 'verified', json_build_array(
         json_build_object('bar', row_to_json(bar), 'newBars', (
           select coalesce(json_agg(json_build_object('time', time, 'open', open, 'high', high, 'low', low, 'close',
                                                      case when listed.old_clock = '14:00' then close - 0.5 else close end)), '[]')
             from bars as new_bar where new_bar.symbol = bar.symbol and new_bar.clock = any (listed.new_clocks))))))
  from (values ('^VIX', '03:00', array['03:15']), ('^VIX', '16:15', array['16:00']), ('^VIX', '04:00', array['04:15']),
               ('^TNX', '10:30', array['10:20', '10:50']),
               ('^TNX', '14:00', array['13:50']), ('^IRX', '10:30', array['10:20', '10:50'])) as listed (symbol, old_clock, new_clocks)
  join bars as bar on bar.symbol = listed.symbol and bar.clock = listed.old_clock;
SQL
}
# The list of these bars, written by the check itself.
list_verified_bars() {
  node --input-type=module -e '
    const { renderVerifiedList } = await import(process.argv[2]);
    process.stdout.write(renderVerifiedList(JSON.parse(process.argv[1])));
  ' "$(select_verified_bars)" "$REPO_ROOT/scripts/verify-index-bars-at-old-times.mjs"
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
# Without the list of the check it queues the walks of the two series that wait and moves nothing.
queued_walks="(select count(*) = 2 $jobs cursor is null and priority_until > now() and (symbol, interval) in (('^VIX', '30m'), ('^TYX', '15m')))
   and (select count(*) = 2 $jobs cursor is null)"
check 2026-12-26-index-bars-at-old-times.sql \
  "$queued_walks and (select count(*) = 1 from public.market_candles_quarantine)"
[[ "$(candles lake)" == "$seeded_candles" ]] || fail 'index bars at old times: moved a bar without a list'
# With it, only listed bars go that have not changed since. Another repair's backup keeps its place, and its bar stays.
preamble="$(list_verified_bars)"$'\n'
moved_bars="(select array_agg(close order by close) = '{32,33,35,41,42,43}' from public.market_candles where symbol = '^VIX' and interval = '30m')
   and (select array_agg(close order by close) = '{31,34}' from public.market_candles_quarantine where symbol = '^VIX')
   and (select array_agg(close order by close) = '{3,4,4,4}' from public.market_candles where symbol = '^TNX' and interval = '30m')
   and (select array_agg(close) = '{3}' from public.market_candles_quarantine where symbol = '^TNX')
   and (select array_agg(close order by close) = '{3,4,4}' from public.market_candles where symbol = '^IRX')
   and (select count(*) = 1 and max(close) = 9 and max(quarantine_reason) = 'of another repair'
          from public.market_candles_quarantine where symbol = '^IRX')
   and (select count(*) = 1 from public.market_candles where symbol = '^TYX' and interval = '15m')"
check 2026-12-26-index-bars-at-old-times.sql "$queued_walks and $moved_bars"
check_undo 2026-12-26-index-bars-at-old-times.sql
# After an undo its own copies do not stand in the way.
run_script lake 2026-12-26-index-bars-at-old-times.sql -v apply=1 >/dev/null
[[ "$(sql lake -c "select $moved_bars")" == t ]] || fail 'index bars at old times: a second apply after the undo'
check_undo 2026-12-26-index-bars-at-old-times.sql
check_way_back 2026-12-26-index-bars-at-old-times.sql '41, 42, 51, 52'
preamble=''
check 2026-12-25-off-grid-legacy-bars-quarantine.sql \
  "(select count(*) = 1 and min(source_provider) = 'alpaca_sip' from public.market_candles where symbol = 'LMT')
   and exists (select 1 from public.market_candles_quarantine where symbol = 'LMT')"
check_undo 2026-12-25-off-grid-legacy-bars-quarantine.sql

# DV's days have an undo script of their own. It starts from what the first script leaves.
dv_days=2026-12-26-dv-pre-listing-days.sql
dv_jobs="select * from public.data_quality_jobs order by venue, symbol, interval, mode"
dv_start="select oldest_time from public.market_ingestion_state where symbol = 'DV'"
is_dv_clean="(select count(*) = 1 from public.market_candles where symbol = 'DV' and interval = '1d')
   and (select open = 35 from public.market_candles where symbol = 'DV' and interval = '1M')
   and (select count(*) = 186 from public.market_candles_quarantine where symbol = 'DV')
   and ($dv_start) = 1619011800000"
check "$dv_days" "$is_dv_clean"
[[ "$(sql lake -c "$dv_jobs")" == "$(sql seeded_lake -c "$dv_jobs")" ]] || fail "$dv_days: a job changed"
if run_script lake "$dv_days" -v apply=1 >/dev/null; then fail "$dv_days: a second run passed the check"; fi
[[ "$(sql lake -c "select $is_dv_clean")" == t ]] || fail "$dv_days: a second run changed rows"

sql postgres -c 'create database applied_lake template lake'
template=applied_lake
original_dump="$seeded_dump"
seeded_dump="$(dump applied_lake)"
check 2026-12-26-dv-pre-listing-days-undo.sql \
  "(select count(*) = 186 from public.market_candles where symbol = 'DV' and interval = '1d')
   and not exists (select 1 from public.market_candles_quarantine where symbol = 'DV')
   and ($dv_start) = 1595856600000"
[[ "$(candles lake)" == "$seeded_candles" ]] || fail "$dv_days: the undo did not restore the candles"
template=seeded_lake
seeded_dump="$original_dump"

# The week of the listing opens at 36.90 as well once a walk has built it from those days.
fresh_lake
sql lake -c "update public.market_candles set open = 36.9 where symbol = 'DV' and interval = '1w'"
before="$(candles lake)"
run_script lake "$dv_days" -v apply=1 >/dev/null || fail "$dv_days: refused a week that opens at 36.90"
[[ "$(sql lake -c "select count(*) from public.market_candles where symbol = 'DV' and open = 35")" == 3 ]] \
  || fail "$dv_days: the week was not corrected"
run_script lake 2026-12-26-dv-pre-listing-days-undo.sql -v apply=1 >/dev/null
[[ "$(candles lake)" == "$before" ]] || fail "$dv_days: the undo did not restore the week"

# Any other state than the reported one stops the script.
for other_state in \
  "update public.market_candles set volume = 5 where symbol = 'DV' and time = 1618925400000" \
  "delete from public.market_candles where symbol = 'DV' and time = 1595856600000" \
  "insert into public.market_candles values ('stocks', 'DV', '1M', 1556683200000, 30, 31, 29, 30, 9, now(), 'yahoo')" \
  "insert into public.market_candles_quarantine (venue, symbol, interval, time, open, high, low, close, volume, ingested_at, quarantine_reason)
   values ('stocks', 'DV', '1d', 1595856600000, 1, 1, 1, 1, 1, now(), 'other')"; do
  fresh_lake
  sql lake -c "$other_state"
  before="$(dump lake)"
  if run_script lake "$dv_days" -v apply=1 >/dev/null; then fail "$dv_days: ran on: $other_state"; fi
  [[ "$(dump lake)" == "$before" ]] || fail "$dv_days: wrote on: $other_state"
done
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
printf 'runbook-apply-gate: 13 scripts, 15 gates: only apply=1 persists; the undo and the copies restore\n'
