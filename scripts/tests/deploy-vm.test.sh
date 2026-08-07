#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TEST_ROOT="$(mktemp -d)"
trap 'rm -rf "$TEST_ROOT"' EXIT

mkdir -p "$TEST_ROOT/bin" "$TEST_ROOT/runtime"
touch "$TEST_ROOT/runtime/docker-compose.yml" "$TEST_ROOT/runtime/.env"

cat > "$TEST_ROOT/bin/docker" <<'STUB'
#!/usr/bin/env bash
printf 'docker %s\n' "$*" >> "$DEPLOY_TEST_LOG"
if [[ "${DEPLOY_TEST_DOCKER_MODE:-healthy}" == "up_fail" && "$*" == *" up -d --build"* ]]; then
  exit 1
fi
exit "${DEPLOY_TEST_DOCKER_STATUS:-0}"
STUB

cat > "$TEST_ROOT/bin/curl" <<'STUB'
#!/usr/bin/env bash
url="${*: -1}"
case "${DEPLOY_TEST_CURL_MODE:-healthy}:$url" in
  service_down:*) exit 7 ;;
  invalid_universe:*/health) printf '{"ok":true}\n' ;;
  invalid_universe:*/backtests/universe*) printf '{"symbols":[],"total":0,"version":"test"}\n' ;;
  app_universe_down:*/api/backtester/universe*) exit 7 ;;
  *:*/health) printf '{"ok":true}\n' ;;
  *:*/backtests/universe*|*:*/api/backtester/universe*)
    printf '{"symbols":[{"symbol":"A"}],"total":12690,"version":"test"}\n'
    ;;
  *:*) printf '<html>ok</html>\n' ;;
esac
STUB

chmod +x "$TEST_ROOT/bin/docker" "$TEST_ROOT/bin/curl"

export PATH="$TEST_ROOT/bin:$PATH"
export DEPLOY_TEST_LOG="$TEST_ROOT/deploy.log"
export PROCHARTING_SUPABASE_RUNTIME_DIR="$TEST_ROOT/runtime"
export PROCHARTS_ENV_FILE="$TEST_ROOT/app.env"
export PROCHARTS_MARKET_DATA_HEALTH_ATTEMPTS=1
export PROCHARTS_HEALTH_RETRY_DELAY_SECONDS=0

# shellcheck source=../deploy-vm.sh
source "$REPO_ROOT/scripts/deploy-vm.sh"

assert_log_contains() {
  if ! grep -Fq "$1" "$DEPLOY_TEST_LOG"; then
    echo "Expected deploy log to contain: $1" >&2
    exit 1
  fi
}

: > "$DEPLOY_TEST_LOG"
DEPLOY_TEST_CURL_MODE=healthy deploy_market_data_service
assert_log_contains "up -d --build"

: > "$DEPLOY_TEST_LOG"
if DEPLOY_TEST_DOCKER_MODE=up_fail deploy_market_data_service; then
  echo "Expected a failed Compose start to fail deployment." >&2
  exit 1
fi
assert_log_contains "ps"
assert_log_contains "logs --tail=120 market-data"

: > "$DEPLOY_TEST_LOG"
if DEPLOY_TEST_CURL_MODE=service_down deploy_market_data_service; then
  echo "Expected an unreachable market-data service to fail deployment." >&2
  exit 1
fi
assert_log_contains "ps"
assert_log_contains "logs --tail=120 market-data"

: > "$DEPLOY_TEST_LOG"
if DEPLOY_TEST_CURL_MODE=invalid_universe deploy_market_data_service; then
  echo "Expected an empty universe to fail deployment." >&2
  exit 1
fi
assert_log_contains "logs --tail=120 market-data"

MARKET_DATA_URL="http://127.0.0.1:8080"
DEPLOY_TEST_CURL_MODE=healthy probe_deployed_app
if DEPLOY_TEST_CURL_MODE=app_universe_down probe_deployed_app; then
  echo "Expected the app proxy universe failure to fail deployment." >&2
  exit 1
fi

echo "deploy-vm tests passed"
