#!/usr/bin/env bash
# docs/runbooks/2026-12-25-nyse-short-days-reread.sql, run as its header says. Only apply=1 may commit.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CONTAINER_NAME="procharts-short-days-reread-test-${RANDOM}-$$"
trap 'docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true' EXIT
docker run --name "$CONTAINER_NAME" --env POSTGRES_PASSWORD=test-only \
  --tmpfs /var/lib/postgresql/data \
  --volume "$REPO_ROOT/infra/supabase/migrations:/migrations:ro" \
  --detach postgres:15 >/dev/null
for _ in {1..30}; do
  if docker exec "$CONTAINER_NAME" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

sql() {
  docker exec -i "$CONTAINER_NAME" psql -X -U postgres -d postgres \
    -v ON_ERROR_STOP=1 -qAt "$@"
}

sql -c 'create role anon; create role authenticated; create role service_role;'
for migration in 006_market_data_candles.sql 016_market_fetch_window_claims.sql \
                 019_scanner_metrics.sql 022_symbol_directory.sql 037_data_quality.sql; do
  sql -c 'set client_min_messages = warning' -f "/migrations/$migration" >/dev/null
done

# KO is affected. TWTR has left the directory and is on the script's own list. A worker holds HELD's daily walk.
# REPAIR's daily walk has priority because it repairs a price. FRESH's weekly and monthly walks have never run.
# YOUNG was listed after the five days, and AAPL trades on NASDAQ.
sql <<'SQL'
insert into public.symbol_directory (symbol, exchange, source_version)
select symbol, case symbol when 'AAPL' then 'NASDAQ' else 'NYSE' end, 'test'
  from unnest(array['KO', 'HELD', 'REPAIR', 'FRESH', 'YOUNG', 'AAPL']) as symbol;
insert into public.market_ingestion_state (venue, symbol, interval, oldest_time)
select 'stocks', symbol, '1d', case symbol when 'YOUNG' then 1700000000000 else 1500000000000 end
  from unnest(array['KO', 'TWTR', 'HELD', 'REPAIR', 'FRESH', 'YOUNG', 'AAPL']) as symbol;
insert into public.data_quality_jobs
  (venue, symbol, interval, mode, cursor, checked_at, next_check_at, attempts, locked_until, priority_until)
select 'stocks', symbol, interval, mode, 1600000000000,
       case when symbol = 'FRESH' and interval in ('1w', '1M') then null else now() - interval '2 days' end,
       now() - interval '1 day', 2,
       case when (symbol, interval) = ('HELD', '1d') then now() + interval '1 hour' end,
       case when (symbol, interval) = ('REPAIR', '1d') then now() + interval '1 day' end
  from unnest(array['KO', 'TWTR', 'HELD', 'REPAIR', 'FRESH', 'YOUNG', 'AAPL']) as symbol
 cross join unnest(array['1h', '1d', '1w', '1M']) as interval
 cross join unnest(array['tail', 'history']) as mode;
create table public.jobs_before as table public.data_quality_jobs;
SQL

run_script() {
  docker exec -i "$CONTAINER_NAME" psql -U postgres -d postgres -q "$@" \
    <"$REPO_ROOT/docs/runbooks/2026-12-25-nyse-short-days-reread.sql"
}
changed_jobs() {
  sql -c "select string_agg(job.symbol || ' ' || job.interval || ' ' || job.mode, ', '
                            order by job.symbol, job.interval collate \"C\", job.mode)
            from public.data_quality_jobs as job
            join public.jobs_before as before using (venue, symbol, interval, mode)
           where row(job.*) is distinct from row(before.*)"
}
expect() {
  local what="$1" expected="$2" actual="$3"
  if [[ "$actual" != "$expected" ]]; then
    printf '%s\n  expected: %s\n  actual:   %s\n' "$what" "$expected" "$actual" >&2
    exit 1
  fi
}

dry_run() {
  local output
  output="$(run_script "$@")"
  expect "committed with ${*:-no apply}" '' "$(changed_jobs)"
  expect "last line with ${*:-no apply}" 'Dry run, nothing changed. Only -v apply=1 commits.' \
    "$(tail -n 1 <<<"$output")"
}
dry_run
for value in 0 false invalid '' true yes on 01 10; do
  dry_run -v "apply=$value"
done

output="$(run_script -v apply=1)"
expect 'last line with apply=1' 'Applied.' "$(tail -n 1 <<<"$output")"
restarted='FRESH 1d history, HELD 1M history, HELD 1w history, KO 1M history, KO 1d history, KO 1w history, '
restarted+='REPAIR 1M history, REPAIR 1w history, TWTR 1M history, TWTR 1d history, TWTR 1w history'
expect 'jobs changed by apply=1' "$restarted" "$(changed_jobs)"
expect 'state of the restarted walks' t "$(sql -c "
  select bool_and(job.cursor is null and job.attempts = 0 and case job.interval
           when '1d' then job.next_check_at between now() - interval '1 minute' and now()
                      and job.priority_until between now() + interval '11 hours' and now() + interval '12 hours'
           else job.next_check_at = to_timestamp(0) and job.priority_until is null end)
    from public.data_quality_jobs as job
    join public.jobs_before as before using (venue, symbol, interval, mode)
   where row(job.*) is distinct from row(before.*)")"

echo 'nyse-short-days-reread: only apply=1 commits'
