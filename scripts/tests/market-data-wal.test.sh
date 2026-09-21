#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CONTAINER_NAME="procharts-market-data-wal-test-${RANDOM}-$$"
trap 'docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true' EXIT
docker run --name "$CONTAINER_NAME" --env POSTGRES_PASSWORD=test-only \
  --volume "$REPO_ROOT/infra/supabase/scripts/market-data-wal.sql:/market-data-wal.sql:ro" \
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

sql <<'SQL'
create table original_snapshot as
select symbol, 100::double precision as close, now() as updated_at,
  (select jsonb_object_agg('metric_' || metric, (symbol * metric % 10007) / 100.0)
   from generate_series(1, 80) metric) as values
from generate_series(1, 3000) symbol;
alter table original_snapshot add primary key (symbol);
create table compressed_snapshot (like original_snapshot including all);
insert into compressed_snapshot select * from original_snapshot;
SQL

measure_update_wal() {
  local table_name="$1"
  sql <<SQL
checkpoint;
select pg_current_wal_insert_lsn() as start_lsn \gset
update $table_name set close = close + 1, updated_at = clock_timestamp();
select pg_wal_lsn_diff(pg_current_wal_insert_lsn(), :'start_lsn');
SQL
}

original_bytes="$(measure_update_wal original_snapshot)"
sql -f /market-data-wal.sql >/dev/null
sql -f /market-data-wal.sql >/dev/null
settings="$(sql -c "select current_setting('wal_compression'), current_setting('checkpoint_timeout'), current_setting('checkpoint_completion_target'), current_setting('max_wal_size'), current_setting('min_wal_size'), current_setting('fsync'), current_setting('full_page_writes')")"
[[ "$settings" == 'pglz|15min|0.9|2GB|256MB|on|on' ]]
compressed_bytes="$(measure_update_wal compressed_snapshot)"
[[ "$compressed_bytes" -lt "$original_bytes" ]]
[[ "$(sql -c 'select count(*) from compressed_snapshot where close = 101')" == 3000 ]]
[[ "$(sql -c 'select count(*) from original_snapshot original join compressed_snapshot compressed using (symbol) where original.values is distinct from compressed.values')" == 0 ]]
docker restart "$CONTAINER_NAME" >/dev/null
for _ in {1..30}; do
  if docker exec "$CONTAINER_NAME" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
[[ "$(sql -c 'show wal_compression')" == pglz ]]
[[ "$(sql -c 'select count(*) from compressed_snapshot where close = 101')" == 3000 ]]
printf 'WAL bytes: original=%s compressed=%s; settings persisted; durability and 3000 rows verified\n' \
  "$original_bytes" "$compressed_bytes"
