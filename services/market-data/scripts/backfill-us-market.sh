#!/usr/bin/env bash
# Full US-market backfill runner. Runs on the VM host (or any machine with the
# repo checkout + the Supabase runtime): refreshes the symbol universe, then
# walks every supported interval — deepest history first — and ingests it via
# the market-data container. Fully resumable: re-run any time, already-loaded
# ranges are skipped via market_ingestion_state.
#
#   bash services/market-data/scripts/backfill-us-market.sh
#
# Exit contract: 0 = complete, 10 = one or more series failed, every other
# nonzero status is fatal/container infrastructure failure and is propagated.
#
# Knobs (env):
#   INTERVALS   space-separated, default all 11, deepest first
#   SLEEP_MS    pause between upstream windows (default 300)
#   MAX_WINDOWS per tail/history phase (default 1000000 = effectively unbounded)
#   VENUE       stocks (default) | indices | forex | commodities | bonds
#   SYMBOLS     symbols file path (default: the checked-in universe for VENUE)
#   REFRESH     0 = reuse an existing symbols file, 1 = refetch (default 1; stocks only)
#   BUILD_IMAGE 0 = reuse the deployed image, 1 = build before running (default 1)
#   MARKET_DATA_IMAGE pin the image explicitly; with BUILD_IMAGE=0 and no pin the runner
#               reads the reference off the running lake container and fails if there is none
#   TAIL_ONLY   1 = refresh recent tails without walking older history (default 0)
#   TO          end of the fetch window as an ISO UTC time, passed as backfill.ts --to (default:
#               now). The nightly workflow's session guard sets it to 1 ms before today's 09:30
#               New York open while the session is open, so the run stores no forming daily bar.
#   RUN_LABEL   a Docker label (name=value) for the one-off containers, so the caller can find them
#   USE_ALPACA  1 = load optional credentials from PROCHARTS_ENV_FILE (default 0)
#   ALLOW_LARGE_BACKFILL=1 acknowledges full-universe intraday storage scale
#   MIN_FREE_GB minimum free host disk (default 200 Yahoo / 1000 Alpaca; 0 skips)
#   PROCHARTING_SUPABASE_RUNTIME_DIR Supabase runtime (default VM runtime path)
#   PROCHARTING_MARKET_DATA_WORK_DIR symbols directory (default /tmp)
#   PROCHARTS_ENV_FILE optional Alpaca credentials file (default app env path)
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
SERVICE_DIR="$ROOT_DIR/services/market-data"
RUNTIME_DIR="${PROCHARTING_SUPABASE_RUNTIME_DIR:-/home/ooo/procharts-supabase/runtime}"
APP_ENV_FILE="${PROCHARTS_ENV_FILE:-/etc/procharts/app.env}"
COMPOSE_FILE="$SERVICE_DIR/docker-compose.yml"
WORK_DIR="${PROCHARTING_MARKET_DATA_WORK_DIR:-/tmp/procharting-market-data}"
VENUE="${VENUE:-stocks}"
case "$VENUE" in
  stocks) DEFAULT_SYMBOLS_FILE="$WORK_DIR/us-stocks.txt" ;;
  indices|forex|commodities|bonds) DEFAULT_SYMBOLS_FILE="$SERVICE_DIR/symbols/$VENUE.txt" ;;
  *) echo "[us-backfill] unsupported VENUE \"$VENUE\"." >&2; exit 1 ;;
esac
SYMBOLS_FILE="${SYMBOLS:-$DEFAULT_SYMBOLS_FILE}"
INTERVALS="${INTERVALS:-1d 1w 1M 1h 4h 8h 12h 30m 15m 5m 1m}"
SLEEP_MS="${SLEEP_MS:-300}"
MAX_WINDOWS="${MAX_WINDOWS:-1000000}"
USE_ALPACA="${USE_ALPACA:-0}"
REFRESH="${REFRESH:-1}"
BUILD_IMAGE="${BUILD_IMAGE:-1}"
TAIL_ONLY="${TAIL_ONLY:-0}"
TO="${TO:-}"

# The market-data image the deployed lake is actually running.
#
# Compose resolves `image: ${MARKET_DATA_IMAGE:-procharting-market-data:local}` and the
# deploy passes the released GHCR tag (scripts/deploy-vm.sh market_data_compose_with_images).
# A scheduled run that leaves the variable unset therefore silently resolves the stale local
# tag rather than the build serving production -- which is how the nightly sweep came to
# reject venues the running lake accepts. Read the reference off the running container so
# "reusing the deployed image" is a fact rather than an intention.
resolve_deployed_market_data_image() {
  local container image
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
  [[ -n "$container" ]] || return 1
  image="$(docker inspect --format '{{.Config.Image}}' "$container" 2>/dev/null)"
  [[ -n "$image" ]] || return 1
  printf '%s\n' "$image"
}

load_alpaca_credentials() {
  local entry name value
  while IFS= read -r -d '' entry; do
    name="${entry%%=*}"
    case "$name" in
      ALPACA_API_KEY|ALPACA_API_KEY_ID|ALPACA_SECRET_KEY|ALPACA_API_SECRET_KEY)
        value="${entry#*=}"
        printf -v "$name" '%s' "$value"
        export "$name"
        ;;
    esac
  done < <(
    (
      set -a
      # Source only in an isolated subshell; import the four credentials above.
      # shellcheck disable=SC1090
      source "$APP_ENV_FILE" >/dev/null
      env -0
    )
  )
}

if [[ "$REFRESH" != "0" && "$REFRESH" != "1" ]]; then
  echo "[us-backfill] REFRESH must be 0 or 1." >&2
  exit 1
fi
if [[ "$BUILD_IMAGE" != "0" && "$BUILD_IMAGE" != "1" ]]; then
  echo "[us-backfill] BUILD_IMAGE must be 0 or 1." >&2
  exit 1
fi
if [[ "$TAIL_ONLY" != "0" && "$TAIL_ONLY" != "1" ]]; then
  echo "[us-backfill] TAIL_ONLY must be 0 or 1." >&2
  exit 1
fi

if [[ -n "$TO" && ! "$TO" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?Z$ ]]; then
  echo "[us-backfill] TO must be an ISO UTC time such as 2026-12-09T14:29:59.999Z." >&2
  exit 1
fi

if [[ ! -r "$RUNTIME_DIR/.env" ]]; then
  echo "[us-backfill] Supabase env not readable: $RUNTIME_DIR/.env" >&2
  exit 1
fi

mkdir -p "$WORK_DIR"
if ! command -v flock >/dev/null 2>&1; then
  echo "[us-backfill] flock is required for exclusive full-US backfill locking." >&2
  exit 1
fi
exec 9>"$RUNTIME_DIR/.procharting-market-data-backfill.lock"
if ! flock -n 9; then
  echo "[us-backfill] another full-US backfill is already running for $RUNTIME_DIR." >&2
  exit 1
fi

HAS_INTRADAY=0
for interval in $INTERVALS; do
  if [[ "$interval" != "1d" && "$interval" != "1w" && "$interval" != "1M" ]]; then
    HAS_INTRADAY=1
    break
  fi
done
if [[ "$HAS_INTRADAY" == "1" && "$VENUE" == "stocks" && "${ALLOW_LARGE_BACKFILL:-0}" != "1" ]]; then
  echo "[us-backfill] intraday full-universe ingestion can consume hundreds of millions of rows." >&2
  echo "[us-backfill] Set ALLOW_LARGE_BACKFILL=1 after confirming database capacity." >&2
  exit 1
fi

if [[ "$USE_ALPACA" == "1" ]]; then
  if [[ -r "$APP_ENV_FILE" ]]; then
    load_alpaca_credentials
  fi
  ALPACA_KEY="${ALPACA_API_KEY:-${ALPACA_API_KEY_ID:-}}"
  ALPACA_SECRET="${ALPACA_SECRET_KEY:-${ALPACA_API_SECRET_KEY:-}}"
  if [[ -z "$ALPACA_KEY" || -z "$ALPACA_SECRET" ]]; then
    echo "[us-backfill] USE_ALPACA=1 but Alpaca credentials are unavailable." >&2
    exit 1
  fi
  echo "[us-backfill] provider depth: Alpaca intraday + Yahoo fallback (large mode)"
else
  export ALPACA_API_KEY="" ALPACA_API_KEY_ID="" ALPACA_SECRET_KEY="" ALPACA_API_SECRET_KEY=""
  echo "[us-backfill] provider depth: Yahoo retention caps (set USE_ALPACA=1 for deeper intraday)"
fi

if [[ -z "${MIN_FREE_GB+x}" ]]; then
  if [[ "$VENUE" != "stocks" ]]; then MIN_FREE_GB=5
  elif [[ "$USE_ALPACA" == "1" ]]; then MIN_FREE_GB=1000
  else MIN_FREE_GB=200; fi
fi
if [[ "$USE_ALPACA" != "0" && "$USE_ALPACA" != "1" ]]; then
  echo "[us-backfill] USE_ALPACA must be 0 or 1." >&2
  exit 1
fi
if [[ ! "$SLEEP_MS" =~ ^[0-9]+$ || ! "$MAX_WINDOWS" =~ ^[1-9][0-9]*$ || ! "$MIN_FREE_GB" =~ ^[0-9]+$ ]]; then
  echo "[us-backfill] SLEEP_MS, MAX_WINDOWS, and MIN_FREE_GB must be non-negative integers (MAX_WINDOWS > 0)." >&2
  exit 1
fi
if (( ${#MIN_FREE_GB} > 7 )) || (( 10#$MIN_FREE_GB > 1000000 )); then
  echo "[us-backfill] MIN_FREE_GB must be between 0 and 1000000." >&2
  exit 1
fi
MIN_FREE_GB=$((10#$MIN_FREE_GB))
AVAILABLE_KB="$(df -Pk "$RUNTIME_DIR" | awk 'NR == 2 { print $4 }')"
if [[ ! "$AVAILABLE_KB" =~ ^[0-9]+$ ]]; then
  echo "[us-backfill] could not determine free disk for $RUNTIME_DIR." >&2
  exit 1
fi
if [[ "$MIN_FREE_GB" != "0" && "$AVAILABLE_KB" -lt $((MIN_FREE_GB * 1024 * 1024)) ]]; then
  echo "[us-backfill] only $((AVAILABLE_KB / 1024 / 1024)) GiB free; require ${MIN_FREE_GB} GiB." >&2
  echo "[us-backfill] Increase capacity or deliberately override MIN_FREE_GB." >&2
  exit 1
fi
echo "[us-backfill] host disk free: $((AVAILABLE_KB / 1024 / 1024)) GiB"

if [[ "$VENUE" == "stocks" ]]; then
  if [[ "$REFRESH" == "1" || ! -s "$SYMBOLS_FILE" ]]; then
    echo "[us-backfill] refreshing symbol universe -> $SYMBOLS_FILE"
    node "$SERVICE_DIR/scripts/fetch-us-symbols.mjs" --output="$SYMBOLS_FILE"
  fi
elif [[ ! -s "$SYMBOLS_FILE" ]]; then
  echo "[us-backfill] missing universe file $SYMBOLS_FILE." >&2
  exit 1
fi
SYMBOLS_FILE="$(cd "$(dirname "$SYMBOLS_FILE")" && pwd)/$(basename "$SYMBOLS_FILE")"
SYMBOL_COUNT="$(awk 'NF && $1 !~ /^#/ { count += 1 } END { print count + 0 }' "$SYMBOLS_FILE")"
INTERVAL_COUNT="$(wc -w <<< "$INTERVALS" | tr -d ' ')"
echo "[us-backfill] venue $VENUE: $SYMBOL_COUNT symbols x $INTERVAL_COUNT intervals; order: $INTERVALS"
if [[ -n "$TO" ]]; then
  echo "[us-backfill] fetch window ends at $TO"
fi

if [[ "$BUILD_IMAGE" == "1" ]]; then
  echo "[us-backfill] building current market-data image"
  if docker compose \
    --env-file "$RUNTIME_DIR/.env" \
    -f "$COMPOSE_FILE" \
    build market-data; then
    :
  else
    BUILD_STATUS=$?
    echo "[us-backfill] image build failed with fatal status $BUILD_STATUS." >&2
    if [[ "$BUILD_STATUS" == "10" ]]; then
      exit 2
    fi
    exit "$BUILD_STATUS"
  fi
elif [[ -n "${MARKET_DATA_IMAGE:-}" ]]; then
  echo "[us-backfill] using the caller's MARKET_DATA_IMAGE: $MARKET_DATA_IMAGE"
elif MARKET_DATA_IMAGE="$(resolve_deployed_market_data_image)"; then
  export MARKET_DATA_IMAGE
  echo "[us-backfill] reusing the deployed market-data image: $MARKET_DATA_IMAGE"
else
  echo "[us-backfill] BUILD_IMAGE=0 but no running market-data container was found." >&2
  echo "[us-backfill] Refusing the compose default, which can be older than the deployed lake." >&2
  exit 2
fi

FAILED_INTERVALS=()
for interval in $INTERVALS; do
  echo "[us-backfill] === interval $interval ==="
  if MARKET_DATA_PORT=8080 docker compose \
    --env-file "$RUNTIME_DIR/.env" \
    -f "$COMPOSE_FILE" \
    run --rm --no-deps ${RUN_LABEL:+"--label=$RUN_LABEL"} \
    -v "$SYMBOLS_FILE:/symbols/universe.txt:ro" \
    market-data \
    node dist/services/market-data/src/backfill.js \
      --venue="$VENUE" \
      --symbols-file=/symbols/universe.txt \
      --intervals="$interval" \
      --sleep-ms="$SLEEP_MS" \
      --max-windows="$MAX_WINDOWS" \
      --tail-only="$TAIL_ONLY" \
      ${TO:+"--to=$TO"}; then
    continue
  else
    RUN_STATUS=$?
  fi

  if [[ "$RUN_STATUS" == "10" ]]; then
    FAILED_INTERVALS+=("$interval")
    echo "[us-backfill] interval $interval completed with failed series; continuing"
  else
    echo "[us-backfill] interval $interval aborted with fatal/container status $RUN_STATUS." >&2
    exit "$RUN_STATUS"
  fi
done

if (( ${#FAILED_INTERVALS[@]} > 0 )); then
  echo "[us-backfill] failed intervals: ${FAILED_INTERVALS[*]} (re-run after resolving upstream errors)" >&2
  exit 10
fi

echo "[us-backfill] all intervals complete"
