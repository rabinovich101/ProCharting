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
build_attempts="$(awk '/ build$/ { count += 1 } END { print count + 0 }' "$DEPLOY_TEST_LOG")"
if [[ "${DEPLOY_TEST_DOCKER_MODE:-healthy}" == "build_flaky" && "$*" == *" build" && "$build_attempts" -lt 3 ]]; then
  exit 1
fi
if [[ "${DEPLOY_TEST_DOCKER_MODE:-healthy}" == "build_fail" && "$*" == *" build" ]]; then
  exit 1
fi
if [[ "${DEPLOY_TEST_DOCKER_MODE:-healthy}" == "up_fail" && "$*" == *" up -d --no-build"* ]]; then
  exit 1
fi
if [[ "${DEPLOY_TEST_DOCKER_MODE:-healthy}" == "version_fail" && "$*" == "compose version" ]]; then
  exit 1
fi
if [[ "${DEPLOY_TEST_DOCKER_MODE:-healthy}" == "python_down" && "$*" == *" exec -T market-data node --input-type=module -e "* ]]; then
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
  truncated_universe:*/health) printf '{"ok":true}\n' ;;
  truncated_universe:*/backtests/universe*) printf '{"symbols":[{"symbol":"A"}],"total":1,"version":"test"}\n' ;;
  wrong_snapshot:*/health) printf '{"ok":true}\n' ;;
  wrong_snapshot:*/backtests/universe*)
    printf '{"symbols":[{"symbol":"A"}],"total":%s,"version":"us-0000000000000000","hash":"%064d"}\n' "$DEPLOY_TEST_EXPECTED_TOTAL" 0
    ;;
  app_universe_down:*/api/backtester/universe*) exit 7 ;;
  *:*/health) printf '{"ok":true}\n' ;;
  *:*/backtests/universe*|*:*/api/backtester/universe*)
    printf '{"symbols":[{"symbol":"A"}],"total":%s,"version":"%s","hash":"%s"}\n' \
      "$DEPLOY_TEST_EXPECTED_TOTAL" "$DEPLOY_TEST_EXPECTED_VERSION" "$DEPLOY_TEST_EXPECTED_HASH"
    ;;
  *:*) printf '<html>ok</html>\n' ;;
esac
STUB

chmod +x "$TEST_ROOT/bin/docker" "$TEST_ROOT/bin/curl"

export PATH="$TEST_ROOT/bin:$PATH"
export DEPLOY_TEST_LOG="$TEST_ROOT/deploy.log"
export PROCHARTING_SUPABASE_RUNTIME_DIR="$TEST_ROOT/runtime"
export PROCHARTS_ENV_FILE="$TEST_ROOT/app.env"
export PROCHARTS_MARKET_DATA_BUILD_ATTEMPTS=3
export PROCHARTS_MARKET_DATA_BUILD_RETRY_DELAY_SECONDS=0
export PROCHARTS_MARKET_DATA_HEALTH_ATTEMPTS=1
export PROCHARTS_HEALTH_RETRY_DELAY_SECONDS=0
export DEPLOY_TEST_EXPECTED_TOTAL
DEPLOY_TEST_EXPECTED_TOTAL="$(sed -nE 's/^# US-listed symbols \(Yahoo-normalized\), ([0-9]+) total$/\1/p' "$REPO_ROOT/services/market-data/symbols/us-stocks.txt" | head -n 1)"
export DEPLOY_TEST_EXPECTED_HASH
DEPLOY_TEST_EXPECTED_HASH="$(
  node -e '
    const { createHash } = require("node:crypto");
    const { readFileSync } = require("node:fs");
    process.stdout.write(createHash("sha256").update(readFileSync(process.argv[1])).digest("hex"));
  ' "$REPO_ROOT/services/market-data/symbols/us-stocks.txt"
)"
export DEPLOY_TEST_EXPECTED_VERSION="us-${DEPLOY_TEST_EXPECTED_HASH:0:16}"

# shellcheck source=../deploy-vm.sh
source "$REPO_ROOT/scripts/deploy-vm.sh"

assert_log_contains() {
  if ! grep -Fq "$1" "$DEPLOY_TEST_LOG"; then
    echo "Expected deploy log to contain: $1" >&2
    exit 1
  fi
}

assert_log_count() {
  local expected="$1"
  local pattern="$2"
  local actual
  actual="$(grep -Fc "$pattern" "$DEPLOY_TEST_LOG" || true)"
  if [[ "$actual" != "$expected" ]]; then
    echo "Expected deploy log to contain '$pattern' $expected times, found $actual." >&2
    exit 1
  fi
}

unset BACKTESTER_TRUSTED_CLIENT_IP_HEADER
configure_backtester_client_ip_header
if [[ "$BACKTESTER_TRUSTED_CLIENT_IP_HEADER" != "cf-connecting-ip" ]]; then
  echo "Expected the Cloudflare VM deploy to trust only cf-connecting-ip by default." >&2
  exit 1
fi
BACKTESTER_TRUSTED_CLIENT_IP_HEADER="x-real-ip"
configure_backtester_client_ip_header
if [[ "$BACKTESTER_TRUSTED_CLIENT_IP_HEADER" != "x-real-ip" ]]; then
  echo "Expected an administrator-selected trusted proxy header to be preserved." >&2
  exit 1
fi

: > "$DEPLOY_TEST_LOG"
DEPLOY_TEST_CURL_MODE=healthy deploy_market_data_service
assert_log_contains " build"
assert_log_contains "up -d --no-build --pull never"
assert_log_contains "exec -T market-data node --input-type=module -e"
assert_log_contains "dist/services/market-data/src/python-runner.js"

: > "$DEPLOY_TEST_LOG"
DEPLOY_TEST_DOCKER_MODE=build_flaky deploy_market_data_service
assert_log_count 3 " build"
assert_log_count 1 "up -d --no-build --pull never"

: > "$DEPLOY_TEST_LOG"
PROCHARTS_MARKET_DATA_DEPLOY=off DEPLOY_TEST_DOCKER_MODE=version_fail deploy_market_data_service
if grep -Fq "up -d --no-build" "$DEPLOY_TEST_LOG"; then
  echo "Explicit market-data opt-out unexpectedly started Compose." >&2
  exit 1
fi

: > "$DEPLOY_TEST_LOG"
if PROCHARTING_SUPABASE_RUNTIME_DIR="$TEST_ROOT/missing-runtime" deploy_market_data_service; then
  echo "Expected a missing Supabase runtime to fail deployment." >&2
  exit 1
fi

: > "$DEPLOY_TEST_LOG"
if DEPLOY_TEST_DOCKER_MODE=version_fail deploy_market_data_service; then
  echo "Expected unavailable Docker Compose to fail deployment." >&2
  exit 1
fi

: > "$DEPLOY_TEST_LOG"
if MARKET_DATA_BUILD_ATTEMPTS=0 deploy_market_data_service; then
  echo "Expected a zero image-build attempt count to fail deployment." >&2
  exit 1
fi
assert_log_count 0 "docker "

: > "$DEPLOY_TEST_LOG"
if MARKET_DATA_BUILD_RETRY_DELAY_SECONDS=invalid deploy_market_data_service; then
  echo "Expected an invalid image-build retry delay to fail deployment." >&2
  exit 1
fi
assert_log_count 0 "docker "

: > "$DEPLOY_TEST_LOG"
if DEPLOY_TEST_DOCKER_MODE=build_fail deploy_market_data_service; then
  echo "Expected an exhausted image build to fail deployment." >&2
  exit 1
fi
assert_log_count 3 " build"
if grep -Fq "up -d --no-build" "$DEPLOY_TEST_LOG"; then
  echo "Compose started even though no image build succeeded." >&2
  exit 1
fi
assert_log_contains "ps"
assert_log_contains "logs --tail=120 market-data"
assert_log_contains "logs --tail=120 python-runner"

: > "$DEPLOY_TEST_LOG"
if DEPLOY_TEST_DOCKER_MODE=up_fail deploy_market_data_service; then
  echo "Expected a failed Compose start to fail deployment." >&2
  exit 1
fi
assert_log_count 1 " build"
assert_log_count 1 "up -d --no-build"
assert_log_contains "ps"
assert_log_contains "logs --tail=120 market-data"
assert_log_contains "logs --tail=120 python-runner"

: > "$DEPLOY_TEST_LOG"
if DEPLOY_TEST_DOCKER_MODE=python_down deploy_market_data_service; then
  echo "Expected an unhealthy Python compiler to fail deployment." >&2
  exit 1
fi
assert_log_contains "exec -T market-data node --input-type=module -e"
assert_log_contains "logs --tail=120 python-runner"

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

: > "$DEPLOY_TEST_LOG"
if DEPLOY_TEST_CURL_MODE=truncated_universe deploy_market_data_service; then
  echo "Expected a truncated positive-count universe to fail deployment." >&2
  exit 1
fi
assert_log_contains "logs --tail=120 market-data"

: > "$DEPLOY_TEST_LOG"
if DEPLOY_TEST_CURL_MODE=wrong_snapshot deploy_market_data_service; then
  echo "Expected a same-size wrong universe snapshot to fail deployment." >&2
  exit 1
fi
assert_log_contains "logs --tail=120 market-data"

MARKET_DATA_URL="http://127.0.0.1:8080"
DEPLOY_TEST_CURL_MODE=healthy probe_deployed_app
if DEPLOY_TEST_CURL_MODE=app_universe_down probe_deployed_app; then
  echo "Expected the app proxy universe failure to fail deployment." >&2
  exit 1
fi
PROCHARTS_MARKET_DATA_DEPLOY=off DEPLOY_TEST_CURL_MODE=app_universe_down probe_deployed_app

echo "deploy-vm tests passed"
