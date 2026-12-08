#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CONTAINER_NAME="procharts-lake-vacuum-test-${RANDOM}-$$"
trap 'docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true' EXIT
docker run --name "$CONTAINER_NAME" --env POSTGRES_PASSWORD=test-only \
  --tmpfs /var/lib/postgresql/data \
  --volume "$REPO_ROOT/infra/supabase/scripts/lake-vacuum.sql:/lake-vacuum.sql:ro" \
  --volume "$REPO_ROOT/infra/supabase/scripts/lake-autovacuum.sql:/lake-autovacuum.sql:ro" \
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

# Stand-ins named like the lake tables; autovacuum is off so only the script vacuums them.
sql <<'SQL'
create table public.market_candles (id int primary key, close double precision)
  with (autovacuum_enabled = false, autovacuum_analyze_scale_factor = 0,
        autovacuum_analyze_threshold = 300000);
insert into public.market_candles select g, g from generate_series(1, 20000) g;
delete from public.market_candles where id % 2 = 0;
create table public.data_quality_leases (id int primary key) with (autovacuum_enabled = false);
insert into public.data_quality_leases select generate_series(1, 2000);
delete from public.data_quality_leases where id % 3 = 0;
create table public.not_in_lake (id int primary key) with (autovacuum_enabled = false);
insert into public.not_in_lake select generate_series(1, 100);
delete from public.not_in_lake;
SQL

vacuum_count() {
  sql -c "select vacuum_count from pg_stat_user_tables where relname = '$1'"
}

# A refusal must exit non-zero with the script's own message, not some other error.
refused() {
  local reason="$1" output
  shift
  if output="$(docker exec -i "$CONTAINER_NAME" psql -X -U postgres -d postgres \
    -v ON_ERROR_STOP=1 -qAt "$@" -f /lake-vacuum.sql 2>&1)"; then
    printf 'expected refusal: %s\n' "$*" >&2
    return 1
  fi
  [[ "$output" == *"lake-vacuum.sql: $reason"* ]]
}

refused 'no table given'
refused 'table not in the allow-list' -v table=not_in_lake
refused 'delay out of range' -v table=data_quality_leases -v delay=0
refused 'delay out of range' -v table=data_quality_leases -v delay=101
refused 'delay out of range' -v table=data_quality_leases -v delay=abc
refused 'limit out of range' -v table=data_quality_leases -v limit=0
sleep 1
[[ "$(vacuum_count not_in_lake)" == 0 ]]
[[ "$(vacuum_count data_quality_leases)" == 0 ]]

for table in data_quality_leases market_candles; do
  sql -v table="$table" -f /lake-vacuum.sql >/dev/null 2>&1
  sql -v table="$table" -v delay=1 -v limit=1000 -f /lake-vacuum.sql >/dev/null 2>&1
done
sleep 1
[[ "$(vacuum_count data_quality_leases)" == 2 ]]
[[ "$(vacuum_count market_candles)" == 2 ]]
[[ "$(sql -c "select n_dead_tup from pg_stat_user_tables where relname = 'market_candles'")" == 0 ]]

sql -f /lake-autovacuum.sql >/dev/null
sql -f /lake-autovacuum.sql >/dev/null
expected='autovacuum_analyze_scale_factor=0
autovacuum_analyze_threshold=300000
autovacuum_enabled=false
autovacuum_vacuum_cost_delay=20
autovacuum_vacuum_cost_limit=20
autovacuum_vacuum_insert_scale_factor=0
autovacuum_vacuum_insert_threshold=1000000
autovacuum_vacuum_scale_factor=0
autovacuum_vacuum_threshold=500000'
[[ "$(sql -c "select unnest(reloptions) from pg_class where relname = 'market_candles' order by 1")" == "$expected" ]]

sql -c 'alter table public.market_candles reset (autovacuum_vacuum_scale_factor,
  autovacuum_vacuum_threshold, autovacuum_vacuum_insert_scale_factor,
  autovacuum_vacuum_insert_threshold, autovacuum_vacuum_cost_delay, autovacuum_vacuum_cost_limit)'
[[ "$(sql -c "select array_to_string(reloptions, ',') from pg_class where relname = 'market_candles'")" == \
  'autovacuum_enabled=false,autovacuum_analyze_scale_factor=0,autovacuum_analyze_threshold=300000' ]]
printf 'lake-vacuum: bad input refused; two tables vacuumed twice; autovacuum settings applied twice, 056 analyze options kept, reset verified\n'
