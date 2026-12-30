#!/usr/bin/env bash
# The nightly refresh of completed 1d candles, run by infra/release-agent on VM 102.
#
#   NOT_AFTER=<ISO UTC time> bash services/market-data/scripts/refresh-daily-tail.sh
#
# NOT_AFTER is 1 ms before a New York open that has passed or could pass while this runs. No venue
# fetches past it, however long the ones before it took. Empty: every venue fetches up to now. Exit: 0 = every venue ran and no bellwether
# is stale, 1 = a venue failed, a bellwether is stale, or the lake and database were not ready.
set -uo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
RUNTIME_DIR="${PROCHARTING_SUPABASE_RUNTIME_DIR:-/home/ooo/procharts-supabase/runtime}"
COMPOSE_FILE="$ROOT_DIR/services/market-data/docker-compose.yml"
READY_TIMEOUT_SECONDS="${READY_TIMEOUT_SECONDS:-1200}"
READY_POLL_SECONDS="${READY_POLL_SECONDS:-10}"
NOT_AFTER="${NOT_AFTER:-}"
container_label=procharts.daily-tail

# Node is the container's first process and ignores SIGTERM, so a refresh that is stopped or runs
# into its time limit leaves its container writing. A second one beside it would exceed Alpaca's
# request limit.
list_own_containers() {
  docker ps --all --quiet --filter "label=$container_label"
}

# Succeeds only when Docker confirms that none is left.
remove_own_containers() {
  local containers
  containers="$(list_own_containers)" || return 1
  [[ -n "$containers" ]] || return 0
  # Unquoted on purpose: one argument per container id.
  # shellcheck disable=SC2086
  docker rm --force $containers >/dev/null || return 1
  containers="$(list_own_containers)" || return 1
  [[ -z "$containers" ]]
}
# For a run that is stopped. A run that ends by itself checks the result below.
trap 'remove_own_containers || true; exit 143' TERM INT

# The same lookup as backfill-us-market.sh's resolve_deployed_market_data_image, so this waits for
# the container the refresh uses.
find_lake_container() {
  local container
  container="$(
    MARKET_DATA_PORT=8080 docker compose \
      --env-file "$RUNTIME_DIR/.env" \
      -f "$COMPOSE_FILE" \
      ps --status running -q market-data 2>/dev/null | head -n 1
  )"
  # A differently-named Compose project still labels its containers by service.
  if [[ -z "$container" ]]; then
    container="$(
      docker ps --filter 'label=com.docker.compose.service=market-data' \
        --filter 'status=running' -q 2>/dev/null | head -n 1
    )"
  fi
  printf '%s\n' "$container"
}

health_of() {
  docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}' "$1" 2>/dev/null ||
    echo missing
}

# After the daily reboot this can start before the services. The refresh would then fail at once.
wait_until_ready() {
  local deadline=$((SECONDS + READY_TIMEOUT_SECONDS)) lake lake_health db_health
  while :; do
    lake="$(find_lake_container)"
    lake_health="$([[ -n "$lake" ]] && health_of "$lake" || echo 'not running')"
    db_health="$(health_of supabase-db)"
    if [[ "$lake_health" == healthy && "$db_health" == healthy ]]; then
      echo "[daily-tail] market-data and supabase-db are healthy."
      return 0
    fi
    if ((SECONDS >= deadline)); then
      echo "[daily-tail] not ready: market-data is $lake_health, supabase-db is $db_health." >&2
      return 1
    fi
    echo "[daily-tail] waiting: market-data is $lake_health, supabase-db is $db_health."
    sleep "$READY_POLL_SECONDS"
  done
}

# Every venue is attempted even if an earlier one fails, so one upstream problem does not starve the
# rest. Status 10 is not a failure: the stock universe holds thousands of warrants, units and rights
# Yahoo has no data for, so that leg reports per-series failures on every run.
refresh_venues() {
  local venue status series_failures log_directory now to failed=0
  log_directory="$(mktemp -d)"
  for venue in stocks forex commodities bonds; do
    if ! remove_own_containers; then
      echo "[daily-tail] a container of another refresh may still be writing; $venue does not start." >&2
      failed=1
      break
    fi
    echo "[daily-tail] $venue"
    # Fixed here: without TO the container would use its own start, which can be after the open.
    now="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"
    to=''
    if [[ -n "$NOT_AFTER" ]]; then
      # Both are UTC in one format, so their text sorts by time.
      if [[ "$now" < "$NOT_AFTER" ]]; then to="$now"; else to="$NOT_AFTER"; fi
    fi
    # pipefail is set, so the pipeline reports the refresh's status, not tee's. SLEEP_MS paces the
    # Alpaca leg to about 85 requests a minute, which leaves the live lake room under the Basic
    # plan's 200. SIP supplies the session that just closed; Yahoo has no valid row for it at night.
    VENUE="$venue" BUILD_IMAGE=0 INTERVALS=1d MAX_WINDOWS=1 MIN_FREE_GB=2 REFRESH=1 SLEEP_MS=400 \
      TAIL_ONLY=1 TO="$to" USE_ALPACA=1 RUN_LABEL="$container_label=1" \
      bash "$ROOT_DIR/services/market-data/scripts/backfill-us-market.sh" 2>&1 |
      tee "$log_directory/$venue.log"
    status=$?
    series_failures="$(grep -c ' failed: ' "$log_directory/$venue.log")"
    echo "[daily-tail] $venue ended with status $status; per-series upstream failures: $series_failures"
    if ((status != 0 && status != 10)); then failed=1; fi
  done
  rm -rf -- "$log_directory"
  return "$failed"
}

result=0
if wait_until_ready; then
  refresh_venues || result=1
else
  result=1
fi
# The refresh's own status cannot say whether the data is current, so this runs either way. After the
# close every bellwether must hold the settled session. With the session open, one that a user viewed
# already holds today's forming bar, and the others are one session behind it.
if ! remove_own_containers; then
  echo '[daily-tail] could not confirm that every refresh container is gone.' >&2
  result=1
fi
sessions_behind=1
if [[ -n "$NOT_AFTER" && "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" > "$NOT_AFTER" ]]; then sessions_behind=2; fi
AUDIT_MAX_SESSIONS_BEHIND="$sessions_behind" \
  bash "$ROOT_DIR/services/market-data/scripts/audit-tail-freshness.sh" || result=1
exit "$result"
