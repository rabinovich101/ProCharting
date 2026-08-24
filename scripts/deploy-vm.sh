#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="${PROCHARTS_APP_DIR:-app/procharts}"
APP_NAME="${PROCHARTS_APP_NAME:-procharts-app}"
LEGACY_APP_NAME="procharts-demo"
HOST="${PROCHARTS_HOST:-127.0.0.1}"
PORT="${PROCHARTS_PORT:-3000}"
ENV_FILE="${PROCHARTS_ENV_FILE:-/etc/procharts/app.env}"
MARKET_DATA_COMPOSE="$ROOT_DIR/services/market-data/docker-compose.yml"
# One knob for both sides: compose publishes 127.0.0.1:$MARKET_DATA_PORT and the
# app's MARKET_DATA_URL points at it.
MARKET_DATA_PORT="${PROCHARTS_MARKET_DATA_PORT:-8080}"
MARKET_DATA_BUILD_ATTEMPTS="${PROCHARTS_MARKET_DATA_BUILD_ATTEMPTS:-3}"
MARKET_DATA_BUILD_RETRY_DELAY_SECONDS="${PROCHARTS_MARKET_DATA_BUILD_RETRY_DELAY_SECONDS:-5}"
MARKET_DATA_HEALTH_ATTEMPTS="${PROCHARTS_MARKET_DATA_HEALTH_ATTEMPTS:-15}"
HEALTH_RETRY_DELAY_SECONDS="${PROCHARTS_HEALTH_RETRY_DELAY_SECONDS:-1}"
SCANNER_COMPOSE="$ROOT_DIR/services/scanner/docker-compose.yml"
# Same one-knob arrangement as the lake: compose publishes 127.0.0.1:$SCANNER_PORT and the app's
# SCANNER_URL points at it.
SCANNER_PORT="${PROCHARTS_SCANNER_PORT:-8090}"
SCANNER_BUILD_ATTEMPTS="${PROCHARTS_SCANNER_BUILD_ATTEMPTS:-3}"
SCANNER_BUILD_RETRY_DELAY_SECONDS="${PROCHARTS_SCANNER_BUILD_RETRY_DELAY_SECONDS:-5}"
SCANNER_HEALTH_ATTEMPTS="${PROCHARTS_SCANNER_HEALTH_ATTEMPTS:-15}"

market_data_deploy_possible() {
  local runtime_dir="${PROCHARTING_SUPABASE_RUNTIME_DIR:-/home/ooo/procharts-supabase/runtime}"

  [[ -f "$runtime_dir/docker-compose.yml" ]] || return 1
  [[ -f "$runtime_dir/.env" ]] || return 1
  command -v docker >/dev/null 2>&1 || return 1
  docker compose version >/dev/null 2>&1 || return 1
  return 0
}

market_data_deploy_disabled() {
  case "${PROCHARTS_MARKET_DATA_DEPLOY:-auto}" in
    false|0|no|off) return 0 ;;
    *) return 1 ;;
  esac
}

# Wire the app to the lake. Runs after $ENV_FILE is sourced, so an admin-set
# MARKET_DATA_URL (file or runner env) always wins and is never overridden.
# The var is exported for this deploy's app process either way (pm2 inherits
# it, and `pm2 save` persists it across reboots); it is also appended to
# $ENV_FILE when that file is writable — the runner may only have read access.
ensure_market_data_url_env() {
  market_data_deploy_disabled && return 0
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

scanner_deploy_disabled() {
  case "${PROCHARTS_SCANNER_DEPLOY:-auto}" in
    false|0|no|off) return 0 ;;
    *) return 1 ;;
  esac
}

# The scanner engine reads the same Supabase Postgres the lake writes, so its
# prerequisites are identical.
scanner_deploy_possible() {
  market_data_deploy_possible
}

# Wire the app to the scanner engine, on the same terms as the lake: an admin-set
# SCANNER_URL always wins, the var is exported for this deploy's app process
# either way, and it is appended to $ENV_FILE when that file is writable.
ensure_scanner_url_env() {
  scanner_deploy_disabled && return 0
  scanner_deploy_possible || return 0

  if [[ -n "${SCANNER_URL:-}" ]]; then
    return 0
  fi

  export SCANNER_URL="http://127.0.0.1:${SCANNER_PORT}"
  if [[ -f "$ENV_FILE" && -w "$ENV_FILE" ]]; then
    echo "SCANNER_URL=${SCANNER_URL}" >> "$ENV_FILE"
    echo "Added SCANNER_URL=${SCANNER_URL} to $ENV_FILE"
  else
    echo "NOTE: $ENV_FILE is not writable; SCANNER_URL=${SCANNER_URL} is set for this deploy's app process only. Add it to $ENV_FILE to make it permanent."
  fi
}

# The production app is reachable only through Cloudflare Tunnel, which
# overwrites this header at the trusted edge before forwarding to localhost.
# Other deployments must opt into the header their own proxy sanitizes.
configure_backtester_client_ip_header() {
  export BACKTESTER_TRUSTED_CLIENT_IP_HEADER="${BACKTESTER_TRUSTED_CLIENT_IP_HEADER:-cf-connecting-ip}"
}

# Keep the Compose invocation identical for start and failure diagnostics.
market_data_compose() {
  local runtime_dir="${PROCHARTING_SUPABASE_RUNTIME_DIR:-/home/ooo/procharts-supabase/runtime}"

  MARKET_DATA_PORT="$MARKET_DATA_PORT" docker compose \
    --env-file "$runtime_dir/.env" \
    -f "$MARKET_DATA_COMPOSE" \
    "$@"
}

# Keep the Compose invocation identical for start and failure diagnostics.
scanner_compose() {
  local runtime_dir="${PROCHARTING_SUPABASE_RUNTIME_DIR:-/home/ooo/procharts-supabase/runtime}"

  SCANNER_PORT="$SCANNER_PORT" docker compose \
    --env-file "$runtime_dir/.env" \
    -f "$SCANNER_COMPOSE" \
    "$@"
}

dump_scanner_diagnostics() {
  echo "--- scanner compose ps ---" >&2
  scanner_compose ps >&2 || true
  echo "--- scanner logs ---" >&2
  scanner_compose logs --tail=120 scanner >&2 || true
}

build_scanner_image() {
  local attempt
  for ((attempt = 1; attempt <= SCANNER_BUILD_ATTEMPTS; attempt += 1)); do
    if scanner_compose build; then
      return 0
    fi
    echo "Scanner image build attempt ${attempt}/${SCANNER_BUILD_ATTEMPTS} failed." >&2
    if (( attempt < SCANNER_BUILD_ATTEMPTS )); then
      sleep "$SCANNER_BUILD_RETRY_DELAY_SECONDS"
    fi
  done
  return 1
}

# Health alone would pass while the snapshot is still empty, so readiness also
# requires the engine to report coverage it could actually answer a scan from.
probe_scanner_service() {
  curl -fsS "http://127.0.0.1:${SCANNER_PORT}/health" >/dev/null || return 1
  curl -fsS "http://127.0.0.1:${SCANNER_PORT}/coverage?venue=stocks" >/dev/null || return 1
  return 0
}

deploy_scanner_service() {
  if scanner_deploy_disabled; then
    echo "Skipping scanner deployment (PROCHARTS_SCANNER_DEPLOY=${PROCHARTS_SCANNER_DEPLOY:-auto})."
    return 0
  fi
  if ! scanner_deploy_possible; then
    echo "ERROR: scanner deployment prerequisites are unavailable." >&2
    return 1
  fi

  echo "Deploying scanner engine (port ${SCANNER_PORT})..."
  if ! build_scanner_image; then
    echo "ERROR: scanner image build failed after ${SCANNER_BUILD_ATTEMPTS} attempts." >&2
    dump_scanner_diagnostics
    return 1
  fi
  if ! scanner_compose up -d --no-build --pull never; then
    echo "ERROR: scanner Compose start failed." >&2
    dump_scanner_diagnostics
    return 1
  fi

  for ((attempt = 1; attempt <= SCANNER_HEALTH_ATTEMPTS; attempt += 1)); do
    if probe_scanner_service; then
      echo "Scanner engine healthy at http://127.0.0.1:${SCANNER_PORT}/"
      return 0
    fi
    sleep "$HEALTH_RETRY_DELAY_SECONDS"
  done

  echo "ERROR: scanner engine failed readiness." >&2
  dump_scanner_diagnostics
  return 1
}

validate_universe_payload() {
  local universe_file="$ROOT_DIR/services/market-data/symbols/us-stocks.txt"
  local expected_total
  local expected_hash
  local expected_version
  expected_total="$(
    sed -nE "s/^# US-listed symbols \(Yahoo-normalized\), ([0-9]+) total$/\1/p" "$universe_file" |
      head -n 1
  )"
  if [[ ! "$expected_total" =~ ^[1-9][0-9]*$ ]]; then
    echo "The bundled backtest universe has no valid count header." >&2
    return 1
  fi
  expected_hash="$(
    node -e '
      const { createHash } = require("node:crypto");
      const { readFileSync } = require("node:fs");
      process.stdout.write(createHash("sha256").update(readFileSync(process.argv[1])).digest("hex"));
    ' "$universe_file"
  )"
  if [[ ! "$expected_hash" =~ ^[0-9a-f]{64}$ ]]; then
    echo "The bundled backtest universe has no valid content hash." >&2
    return 1
  fi
  expected_version="us-${expected_hash:0:16}"

  node -e '
    let payload;
    try {
      payload = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    } catch {
      process.exit(1);
    }
    const entries = Array.isArray(payload.items) ? payload.items : payload.symbols;
    if (payload.total !== Number(process.argv[1])) process.exit(1);
    if (!Array.isArray(entries) || entries.length < 1) process.exit(1);
    if (payload.hash !== process.argv[2]) process.exit(1);
    if (payload.version !== process.argv[3]) process.exit(1);
  ' "$expected_total" "$expected_hash" "$expected_version"
}

probe_market_data_service() {
  market_data_compose exec -T market-data node --input-type=module -e '
    const { PythonRunnerClient } = await import("./dist/services/market-data/src/python-runner.js");
    const socketPath = process.env.PYTHON_RUNNER_SOCKET_PATH;
    if (!socketPath) process.exit(1);
    const compiler = new PythonRunnerClient(
      { socketPath },
      { timeoutMs: Number(process.env.PYTHON_RUNNER_TIMEOUT_MS || 2000) },
    );
    const program = await compiler.compile(`from procharting import strategy, enter_long
strategy("Deploy readiness")
enter_long(close > open)`);
    if (program.title !== "Deploy readiness") process.exit(1);
  ' \
      >/dev/null &&
    curl -fsS "http://127.0.0.1:${MARKET_DATA_PORT}/health" >/dev/null &&
    curl -fsS "http://127.0.0.1:${MARKET_DATA_PORT}/backtests/universe?q=&offset=0&limit=1" |
      validate_universe_payload
}

dump_market_data_diagnostics() {
  echo "Market-data Compose status:" >&2
  market_data_compose ps >&2 || true
  echo "Market-data logs (last 120 lines):" >&2
  market_data_compose logs --tail=120 market-data >&2 || true
  echo "Python compiler logs (last 120 lines):" >&2
  market_data_compose logs --tail=120 python-runner >&2 || true
}

validate_market_data_build_retry_config() {
  if [[ ! "$MARKET_DATA_BUILD_ATTEMPTS" =~ ^[1-9][0-9]*$ ]]; then
    echo "ERROR: PROCHARTS_MARKET_DATA_BUILD_ATTEMPTS must be a positive integer." >&2
    return 1
  fi
  if [[ ! "$MARKET_DATA_BUILD_RETRY_DELAY_SECONDS" =~ ^[0-9]+$ ]]; then
    echo "ERROR: PROCHARTS_MARKET_DATA_BUILD_RETRY_DELAY_SECONDS must be a nonnegative integer." >&2
    return 1
  fi
}

build_market_data_images() {
  local attempt

  for ((attempt = 1; attempt <= MARKET_DATA_BUILD_ATTEMPTS; attempt += 1)); do
    echo "Building market-data images (attempt ${attempt}/${MARKET_DATA_BUILD_ATTEMPTS})..."
    if market_data_compose build; then
      return 0
    fi
    if ((attempt < MARKET_DATA_BUILD_ATTEMPTS)); then
      echo "Market-data image build failed; retrying in ${MARKET_DATA_BUILD_RETRY_DELAY_SECONDS}s..." >&2
      sleep "$MARKET_DATA_BUILD_RETRY_DELAY_SECONDS"
    fi
  done

  return 1
}

# Starts (or rebuilds) the market-data lake container next to the Supabase
# runtime. Runs after migrations so the complete durable-backtester schema is
# present before readiness is checked. Stock OHLCV and /backtester both require
# the lake, so an unhealthy service must fail the deploy before the app restarts.
deploy_market_data_service() {
  if market_data_deploy_disabled; then
    echo "Skipping market-data lake deploy because PROCHARTS_MARKET_DATA_DEPLOY=${PROCHARTS_MARKET_DATA_DEPLOY}."
    return 0
  fi
  if ! validate_market_data_build_retry_config; then
    return 1
  fi
  if ! market_data_deploy_possible; then
    echo "ERROR: market-data deployment prerequisites are unavailable." >&2
    return 1
  fi

  echo "Deploying market-data lake (port ${MARKET_DATA_PORT})..."
  if ! build_market_data_images; then
    echo "ERROR: market-data image build failed after ${MARKET_DATA_BUILD_ATTEMPTS} attempts." >&2
    dump_market_data_diagnostics
    return 1
  fi
  if ! market_data_compose up -d --no-build --pull never; then
    echo "ERROR: market-data Compose start failed." >&2
    dump_market_data_diagnostics
    return 1
  fi

  for ((attempt = 1; attempt <= MARKET_DATA_HEALTH_ATTEMPTS; attempt += 1)); do
    if probe_market_data_service; then
      echo "Market-data lake and backtest universe healthy at http://127.0.0.1:${MARKET_DATA_PORT}/"
      return 0
    fi
    sleep "$HEALTH_RETRY_DELAY_SECONDS"
  done

  echo "ERROR: market-data lake or backtest universe failed readiness." >&2
  dump_market_data_diagnostics
  return 1
}

probe_deployed_app() {
  curl -fsS "http://${HOST}:${PORT}/" >/dev/null || return 1
  if ! market_data_deploy_disabled && [[ -n "${MARKET_DATA_URL:-}" ]]; then
    curl -fsS "http://${HOST}:${PORT}/api/backtester/universe?q=&offset=0&limit=1" |
      validate_universe_payload
  fi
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

main() {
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
ensure_scanner_url_env
configure_backtester_client_ip_header

for local_env_file in .env.local .env.production.local; do
  if [[ -f "$local_env_file" ]]; then
    mv "$local_env_file" "${local_env_file}.ignored-by-vm-deploy"
    echo "Moved $APP_DIR/$local_env_file aside for VM deployment; $ENV_FILE is authoritative."
  fi
done

run_supabase_migrations

deploy_market_data_service

# After the lake: the engine reads the candles the lake writes, and its readiness
# probe is only meaningful once that side is up.
deploy_scanner_service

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
  if probe_deployed_app; then
    echo "Deployment, market-data lake, and advanced-backtester universe healthy at http://${HOST}:${PORT}/"
    exit 0
  fi

  sleep 1
done

echo "Deployment started, but health check failed at http://${HOST}:${PORT}/" >&2
pm2 logs "$APP_NAME" --lines 80 --nostream >&2 || true
if ! market_data_deploy_disabled && [[ -n "${MARKET_DATA_URL:-}" ]]; then
  dump_market_data_diagnostics
fi
if ! scanner_deploy_disabled && [[ -n "${SCANNER_URL:-}" ]]; then
  dump_scanner_diagnostics
fi
exit 1
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
