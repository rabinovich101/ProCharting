#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CONTAINER_NAME="procharts-fetch-windows-purge-test-${RANDOM}-$$"
trap 'docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true' EXIT
docker run --name "$CONTAINER_NAME" --env POSTGRES_PASSWORD=test-only \
  --tmpfs /var/lib/postgresql/data \
  --volume "$REPO_ROOT/infra/supabase/scripts/market-fetch-windows-purge.sql:/purge.sql:ro" \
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
for migration in 006_market_data_candles.sql 007_market_data_backfill_progress.sql \
                 016_market_fetch_window_claims.sql; do
  sql -f "/migrations/$migration" >/dev/null
done

# 300,000 rows over about 4,000 heap pages, so the purge crosses two of its 2000-page ranges.
# Six kinds, 50,000 each: one symbol per row keeps every identity (0, 0) key unique.
sql <<'SQL'
insert into public.market_fetch_windows
  (venue, symbol, interval, provider, window_start, window_end, bars, fetched_at,
   claim_token, claim_bucket_start, claim_expires_at)
select 'stocks', 'S' || g, '1d', 'yahoo',
       case when g % 6 = 5 then 0 else g end,
       case when g % 6 = 5 then 0 else g + 1 end,
       case g % 6 when 0 then 10 when 1 then 10 when 2 then 0 when 3 then 0 when 4 then 0 else 5 end,
       now() - case g % 6
         when 0 then interval '2 hours'
         when 1 then interval '8 days'
         when 2 then interval '8 days'
         when 3 then interval '32 days'
         when 4 then interval '40 days'
         else interval '8 days' end,
       case when g % 6 = 4 then 'live-owner' end,
       case when g % 6 = 4 then 1 end,
       case when g % 6 = 4 then now() + interval '20 seconds' end
  from generate_series(1, 300000) as g;
SQL
pages="$(sql -c "select pg_relation_size('public.market_fetch_windows') / 8192")"
(( pages > 2000 ))

# A refusal must exit non-zero with the script's own message and delete nothing.
refused() {
  local reason="$1" output
  shift
  if output="$(docker exec -i "$CONTAINER_NAME" psql -X -U postgres -d postgres \
    -v ON_ERROR_STOP=1 -qAt "$@" -f /purge.sql 2>&1)"; then
    printf 'expected refusal: %s\n' "$*" >&2
    return 1
  fi
  [[ "$output" == *"market-fetch-windows-purge.sql: $reason"* ]]
}
refused 'keep_days out of range' -v keep_days=0
refused 'keep_days out of range' -v keep_days=abc
refused 'keep_empty_days out of range' -v keep_empty_days=30
[[ "$(sql -c 'select count(*) from public.market_fetch_windows')" == 300000 ]]

run_purge() {
  docker exec -i "$CONTAINER_NAME" psql -X -U postgres -d postgres \
    -v ON_ERROR_STOP=1 -qAt "$@" -f /purge.sql 2>&1
}

output="$(run_purge)"
[[ "$output" == *'removed 150000 rows'* ]]
expected='bars 2 h|50000
claimed 40 d|50000
empty 8 d|50000'
[[ "$(sql -c "select case
    when claim_token is not null then 'claimed 40 d'
    when bars = 0 then 'empty 8 d'
    else 'bars 2 h' end as kind, count(*)
  from public.market_fetch_windows group by 1 order by 1")" == "$expected" ]]

output="$(run_purge)"
[[ "$output" == *'removed 0 rows'* ]]
[[ "$(sql -c 'select count(*) from public.market_fetch_windows')" == 150000 ]]

# Explicit values: a 1-day bars retention also removes nothing here; a 400-day empty one is
# refused above its 365-day ceiling.
output="$(run_purge -v keep_days=1 -v keep_empty_days=60)"
[[ "$output" == *'removed 0 rows'* ]]
refused 'keep_empty_days out of range' -v keep_empty_days=400
printf 'market-fetch-windows-purge: bad input refused; %s pages purged in ranges; 150000 of 300000 rows removed by kind; second run removed 0\n' "$pages"
