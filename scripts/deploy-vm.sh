#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="${PROCHARTS_APP_DIR:-TEST/binance-chart-test}"
APP_NAME="${PROCHARTS_APP_NAME:-procharts-app}"
LEGACY_APP_NAME="procharts-demo"
HOST="${PROCHARTS_HOST:-127.0.0.1}"
PORT="${PROCHARTS_PORT:-3000}"
ENV_FILE="${PROCHARTS_ENV_FILE:-/etc/procharts/app.env}"
MARKET_DATA_COMPOSE="$ROOT_DIR/services/market-data/docker-compose.yml"
# One knob for both sides: compose publishes 127.0.0.1:$MARKET_DATA_PORT and the
# app's MARKET_DATA_URL points at it.
MARKET_DATA_PORT="${PROCHARTS_MARKET_DATA_PORT:-8080}"

market_data_deploy_possible() {
  local runtime_dir="${PROCHARTING_SUPABASE_RUNTIME_DIR:-/home/ooo/procharts-supabase/runtime}"

  case "${PROCHARTS_MARKET_DATA_DEPLOY:-auto}" in
    false|0|no|off) return 1 ;;
  esac

  [[ -f "$runtime_dir/docker-compose.yml" ]] || return 1
  [[ -f "$runtime_dir/.env" ]] || return 1
  command -v docker >/dev/null 2>&1 || return 1
  docker compose version >/dev/null 2>&1 || return 1
  return 0
}

# Wire the app to the lake. Runs after $ENV_FILE is sourced, so an admin-set
# MARKET_DATA_URL (file or runner env) always wins and is never overridden.
# The var is exported for this deploy's app process either way (pm2 inherits
# it, and `pm2 save` persists it across reboots); it is also appended to
# $ENV_FILE when that file is writable — the runner may only have read access.
ensure_market_data_url_env() {
  market_data_deploy_possible || return 0

  if [[ -n "${MARKET_DATA_URL:-}" ]]; then
    return 0
  fi

  export MARKET_DATA_URL="http://127.0.0.1:${MARKET_DATA_PORT}"
  if [[ -f "$ENV_FILE" && -w "$ENV_FILE" ]]; then
    echo "MARKET_DATA_URL=${MARKET_DATA_URL}" >> "$ENV_FILE"
    echo "Added MARKET_DATA_URL=${MARKET_DATA_URL} to $ENV_FILE"
  else
    echo "NOTE: $ENV_FILE is not writable; MARKET_DATA_URL=${MARKET_DATA_URL} is set for this deploy's app process only. Add it to $ENV_FILE to make it permanent."
  fi
}

# Starts (or rebuilds) the market-data lake container next to the Supabase
# runtime. Runs after migrations so market_candles exists before the first
# request. Failure here must NOT fail the deploy: the app falls back to direct
# upstreams when the lake is unreachable.
deploy_market_data_service() {
  if ! market_data_deploy_possible; then
    echo "Skipping market-data lake deploy (no Supabase runtime/docker, or PROCHARTS_MARKET_DATA_DEPLOY=off)."
    return 0
  fi

  local runtime_dir="${PROCHARTING_SUPABASE_RUNTIME_DIR:-/home/ooo/procharts-supabase/runtime}"

  echo "Deploying market-data lake (port ${MARKET_DATA_PORT})..."
  MARKET_DATA_PORT="$MARKET_DATA_PORT" docker compose \
    --env-file "$runtime_dir/.env" \
    -f "$MARKET_DATA_COMPOSE" \
    up -d --build

  for attempt in {1..15}; do
    if curl -fsS "http://127.0.0.1:${MARKET_DATA_PORT}/health" >/dev/null; then
      echo "Market-data lake healthy at http://127.0.0.1:${MARKET_DATA_PORT}/"
      return 0
    fi
    sleep 1
  done

  echo "WARNING: market-data lake started but health check failed; app will fall back to direct upstreams." >&2
  return 0
}

run_supabase_migrations() {
  local migrations_mode="${PROCHARTS_SUPABASE_MIGRATIONS:-auto}"
  local runtime_dir="${PROCHARTING_SUPABASE_RUNTIME_DIR:-/home/ooo/procharts-supabase/runtime}"

  case "$migrations_mode" in
    false|0|no|off)
      echo "Skipping Supabase migrations because PROCHARTS_SUPABASE_MIGRATIONS=$migrations_mode."
      return
      ;;
  esac

  if [[ ! -f "$runtime_dir/docker-compose.yml" ]]; then
    if [[ "$migrations_mode" == "required" || "$migrations_mode" == "true" || "$migrations_mode" == "1" ]]; then
      echo "Expected Supabase runtime at $runtime_dir before applying migrations." >&2
      exit 1
    fi

    echo "No Supabase runtime found at $runtime_dir; skipping Supabase migrations."
    return
  fi

  echo "Applying Supabase migrations with runtime $runtime_dir..."
  PROCHARTING_SUPABASE_RUNTIME_DIR="$runtime_dir" sh "$ROOT_DIR/infra/supabase/scripts/supabase.sh" migrate
}

cd "$ROOT_DIR"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is required before deployment." >&2
  exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "npm is required before deployment." >&2
  exit 1
fi

if ! command -v pm2 >/dev/null 2>&1; then
  echo "pm2 is required before deployment." >&2
  exit 1
fi

cd "$ROOT_DIR/$APP_DIR"

if [[ ! -f package-lock.json ]]; then
  echo "Expected npm lockfile at $ROOT_DIR/$APP_DIR/package-lock.json" >&2
  exit 1
fi

if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

ensure_market_data_url_env

for local_env_file in .env.local .env.production.local; do
  if [[ -f "$local_env_file" ]]; then
    mv "$local_env_file" "${local_env_file}.ignored-by-vm-deploy"
    echo "Moved $APP_DIR/$local_env_file aside for VM deployment; $ENV_FILE is authoritative."
  fi
done

run_supabase_migrations

deploy_market_data_service || echo "WARNING: market-data lake deploy failed; app will use direct upstreams." >&2

for process_name in "$APP_NAME" "$LEGACY_APP_NAME"; do
  if pm2 describe "$process_name" >/dev/null 2>&1; then
    pm2 delete "$process_name"
  fi
done

rm -rf node_modules
npm ci --prefer-online

if [[ ! -f node_modules/next/dist/server/web/sandbox/index.js ]]; then
  echo "Next.js install is missing node_modules/next/dist/server/web/sandbox/index.js" >&2
  exit 1
fi

npm run build

# GitHub Actions marks spawned processes for cleanup; PM2 apps must outlive the
# deploy job that starts them.
unset RUNNER_TRACKING_ID

pm2 start npm \
  --name "$APP_NAME" \
  --time \
  -- start -- -H "$HOST" -p "$PORT"

pm2 save

for attempt in {1..20}; do
  if curl -fsS "http://${HOST}:${PORT}/" >/dev/null; then
    echo "Deployment healthy at http://${HOST}:${PORT}/"
    exit 0
  fi

  sleep 1
done

echo "Deployment started, but health check failed at http://${HOST}:${PORT}/" >&2
pm2 logs "$APP_NAME" --lines 80 --nostream >&2 || true
exit 1
