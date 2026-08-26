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

# --- blue-green surface -------------------------------------------------
# `active_slot` derives the live slot from Docker rather than a state file, so
# the stub decides which slot is running.
case "$1" in
  ps)
    if [[ "$*" == *"procharts-app-${DEPLOY_TEST_ACTIVE_SLOT:-none}$"* ]]; then
      printf 'containerid123\n'
    fi
    exit 0
    ;;
  inspect)
    printf '%s\n' "${DEPLOY_TEST_ACTIVE_TAG:-}"
    exit 0
    ;;
  images)
    exit 0
    ;;
  pull)
    [[ "${DEPLOY_TEST_DOCKER_MODE:-healthy}" == "app_pull_fail" ]] && exit 1
    exit 0
    ;;
  run)
    [[ "${DEPLOY_TEST_DOCKER_MODE:-healthy}" == "app_run_fail" ]] && exit 1
    exit 0
    ;;
  rm)
    exit 0
    ;;
esac

pull_attempts="$(awk '/ pull$/ { count += 1 } END { print count + 0 }' "$DEPLOY_TEST_LOG")"
if [[ "${DEPLOY_TEST_DOCKER_MODE:-healthy}" == "pull_flaky" && "$*" == *" pull" && "$pull_attempts" -lt 3 ]]; then
  exit 1
fi
if [[ "${DEPLOY_TEST_DOCKER_MODE:-healthy}" == "pull_fail" && "$*" == *" pull" ]]; then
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

cat > "$TEST_ROOT/bin/caddy" <<'STUB'
#!/usr/bin/env bash
printf 'caddy %s\n' "$*" >> "$DEPLOY_TEST_LOG"
[[ "${DEPLOY_TEST_CADDY_MODE:-healthy}" == "reload_fail" ]] && exit 1
exit 0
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
  not_ready:*/api/ready) exit 22 ;;
  *:*/api/ready) printf '{"status":"ready"}\n' ;;
  wrong_sha:*/api/health) printf '{"status":"ok","sha":"someoneelse"}\n' ;;
  *:*/api/health) printf '{"status":"ok","sha":"%s"}\n' "${DEPLOY_TEST_REPORTED_SHA:-abc123}" ;;
  *:*/health) printf '{"ok":true}\n' ;;
  *:*/backtests/universe*|*:*/api/backtester/universe*)
    printf '{"symbols":[{"symbol":"A"}],"total":%s,"version":"%s","hash":"%s"}\n' \
      "$DEPLOY_TEST_EXPECTED_TOTAL" "$DEPLOY_TEST_EXPECTED_VERSION" "$DEPLOY_TEST_EXPECTED_HASH"
    ;;
  *:*) printf '<html>ok</html>\n' ;;
esac
STUB

chmod +x "$TEST_ROOT/bin/docker" "$TEST_ROOT/bin/curl" "$TEST_ROOT/bin/caddy"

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
  if ! grep -Fq -- "$1" "$DEPLOY_TEST_LOG"; then
    echo "Expected deploy log to contain: $1" >&2
    exit 1
  fi
}

assert_log_count() {
  local expected="$1"
  local pattern="$2"
  local actual
  actual="$(grep -Fc -- "$pattern" "$DEPLOY_TEST_LOG" || true)"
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
assert_log_contains " pull"
assert_log_contains "up -d --no-build --pull never --wait"
assert_log_contains "exec -T market-data node --input-type=module -e"
assert_log_contains "dist/services/market-data/src/python-runner.js"

: > "$DEPLOY_TEST_LOG"
DEPLOY_TEST_DOCKER_MODE=pull_flaky deploy_market_data_service
assert_log_count 3 " pull"
assert_log_count 1 "up -d --no-build --pull never --wait"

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
  echo "Expected a zero image-pull attempt count to fail deployment." >&2
  exit 1
fi
assert_log_count 0 "docker "

: > "$DEPLOY_TEST_LOG"
if MARKET_DATA_BUILD_RETRY_DELAY_SECONDS=invalid deploy_market_data_service; then
  echo "Expected an invalid image-pull retry delay to fail deployment." >&2
  exit 1
fi
assert_log_count 0 "docker "

: > "$DEPLOY_TEST_LOG"
if DEPLOY_TEST_DOCKER_MODE=pull_fail deploy_market_data_service; then
  echo "Expected an exhausted image pull to fail deployment." >&2
  exit 1
fi
assert_log_count 3 " pull"
if grep -Fq "up -d --no-build" "$DEPLOY_TEST_LOG"; then
  echo "Compose started even though no image pull succeeded." >&2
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
assert_log_count 1 " pull"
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

# --- blue-green release -------------------------------------------------------
# The property every one of these protects: traffic only ever moves after the
# new container proves itself, and every failure before that point leaves the
# running release serving.

# The harness sources deploy-vm.sh, so its PROCHARTS_* env overrides were already
# resolved into these script-level variables. Set those directly, as the
# market-data cases above do.
CADDYFILE="$TEST_ROOT/procharts.caddyfile"
STATE_FILE="$TEST_ROOT/state/release"
DRAIN_SECONDS=0
APP_READY_ATTEMPTS=3
APP_READY_CONSECUTIVE=2
IMAGE_TAG="sha-abc123"
export DEPLOY_TEST_REPORTED_SHA="abc123"


assert_no_cutover() {
  if grep -Fq "caddy reload" "$DEPLOY_TEST_LOG"; then
    echo "$1" >&2
    exit 1
  fi
  if grep -Fq "docker rm -f procharts-app-blue" "$DEPLOY_TEST_LOG"; then
    echo "The previously live slot was stopped even though traffic never moved." >&2
    exit 1
  fi
}

# A foreign process on the slot port must fail with a clear message rather than a
# raw docker bind error. This is the migration case: the outgoing pm2 app parked
# on a slot port would otherwise break the first blue-green release.
: > "$DEPLOY_TEST_LOG"
cat > "$TEST_ROOT/bin/ss" <<'STUB'
#!/usr/bin/env bash
echo "LISTEN 0 511 127.0.0.1:3001 0.0.0.0:*"
STUB
chmod +x "$TEST_ROOT/bin/ss"
if DEPLOY_TEST_ACTIVE_SLOT=none deploy_app_blue_green; then
  echo "Expected a foreign process on the slot port to fail the release." >&2
  exit 1
fi
assert_log_count 0 "docker run"
# Not assert_no_cutover: blue is the TARGET here, and clearing a stale container
# in the slot being taken is correct. What must not happen is a traffic move.
if grep -Fq "caddy reload" "$DEPLOY_TEST_LOG"; then
  echo "A slot-port collision still moved traffic." >&2
  exit 1
fi
rm -f "$TEST_ROOT/bin/ss"

# A missing image tag must fail outright rather than release something arbitrary.
: > "$DEPLOY_TEST_LOG"
if IMAGE_TAG="" deploy_app_blue_green; then
  echo "Expected a missing image tag to fail the release." >&2
  exit 1
fi
assert_log_count 0 "docker "

# main() wires the service URLs before releasing the app; do the same here so the
# container env assertions below reflect the real deploy path.
ensure_market_data_url_env
ensure_scanner_url_env

# First release: nothing is running, so blue is chosen and traffic moves to it.
: > "$DEPLOY_TEST_LOG"
rm -f "$STATE_FILE"
DEPLOY_TEST_ACTIVE_SLOT=none deploy_app_blue_green
assert_log_contains "pull ghcr.io/rabinovich101/procharting-app:sha-abc123"
assert_log_contains "--name procharts-app-blue"
assert_log_contains "--publish 127.0.0.1:3001:3000"
assert_log_contains "caddy reload"
if ! grep -Fq "reverse_proxy 127.0.0.1:3001" "$CADDYFILE"; then
  echo "Expected the rendered Caddyfile to point at the blue slot port." >&2
  exit 1
fi

# The app must reach its siblings by service name; 127.0.0.1 inside the
# container is the container itself and would break auth at run time.
assert_log_contains "MARKET_DATA_URL=http://market-data:8080"
# The whole env file is handed over, so nothing added to it later is silently
# dropped by the container boundary the way an --env allowlist would drop it.
assert_log_contains "--env-file"
assert_log_contains "SCANNER_URL=http://scanner:8090"
# PROCHARTS_SUPABASE_PROXY_TARGET is intentionally absent: it is baked into
# routes-manifest.json at build time, and passing it here would only desync
# /api/ready from the destinations the rewrites actually use.
if grep -Fq -- "PROCHARTS_SUPABASE_PROXY_TARGET" "$DEPLOY_TEST_LOG"; then
  echo "The deploy passed a build-time-only proxy target as a run-time env." >&2
  exit 1
fi

# Second release alternates to the idle slot and only then stops the old one.
: > "$DEPLOY_TEST_LOG"
DEPLOY_TEST_ACTIVE_SLOT=blue DEPLOY_TEST_ACTIVE_TAG="sha-old999" deploy_app_blue_green
assert_log_contains "--name procharts-app-green"
assert_log_contains "--publish 127.0.0.1:3002:3000"
assert_log_contains "caddy reload"
assert_log_contains "rm -f procharts-app-blue"
if ! grep -Fq "reverse_proxy 127.0.0.1:3002" "$CADDYFILE"; then
  echo "Expected the rendered Caddyfile to follow the cutover to the green slot." >&2
  exit 1
fi
# The displaced release is recorded, which is what makes rollback one command.
if ! grep -Fq "PREVIOUS_TAG=sha-old999" "$STATE_FILE"; then
  echo "Expected the displaced release tag to be recorded for rollback." >&2
  exit 1
fi

# A failed pull must abort before anything live is touched.
: > "$DEPLOY_TEST_LOG"
if DEPLOY_TEST_DOCKER_MODE=app_pull_fail DEPLOY_TEST_ACTIVE_SLOT=blue deploy_app_blue_green; then
  echo "Expected a failed image pull to fail the release." >&2
  exit 1
fi
assert_no_cutover "A failed pull still moved traffic."
assert_log_count 0 "docker run"

# The core guarantee: readiness fails, traffic never moves, old slot survives.
: > "$DEPLOY_TEST_LOG"
if DEPLOY_TEST_CURL_MODE=not_ready DEPLOY_TEST_ACTIVE_SLOT=blue deploy_app_blue_green; then
  echo "Expected a failed readiness gate to fail the release." >&2
  exit 1
fi
assert_no_cutover "A container that never became ready still received traffic."
assert_log_contains "rm -f procharts-app-green"

# A stale process answering on the slot port must not be mistaken for the new
# release: the SHA reported by /api/health has to match the tag being released.
: > "$DEPLOY_TEST_LOG"
if DEPLOY_TEST_CURL_MODE=wrong_sha DEPLOY_TEST_ACTIVE_SLOT=blue deploy_app_blue_green; then
  echo "Expected a SHA mismatch to fail the readiness gate." >&2
  exit 1
fi
assert_no_cutover "A container reporting the wrong build still received traffic."

# If the cutover itself fails, the previous release must keep serving.
: > "$DEPLOY_TEST_LOG"
if DEPLOY_TEST_CADDY_MODE=reload_fail DEPLOY_TEST_ACTIVE_SLOT=blue deploy_app_blue_green; then
  echo "Expected a failed Caddy reload to fail the release." >&2
  exit 1
fi
if grep -Fq "docker rm -f procharts-app-blue" "$DEPLOY_TEST_LOG"; then
  echo "A failed cutover stopped the still-live previous slot." >&2
  exit 1
fi

# An admin-set loopback URL is still rewritten, because loopback cannot work
# from inside the container regardless of who chose it.
MARKET_DATA_URL="http://127.0.0.1:8080" ensure_market_data_url_env
if [[ "$MARKET_DATA_URL" != "http://market-data:8080" ]]; then
  echo "Expected a loopback MARKET_DATA_URL to be rewritten for the container network." >&2
  exit 1
fi
# A deliberate non-loopback host is a real choice and must be preserved.
MARKET_DATA_URL="http://lake.internal:8080" ensure_market_data_url_env
if [[ "$MARKET_DATA_URL" != "http://lake.internal:8080" ]]; then
  echo "Expected a non-loopback MARKET_DATA_URL to be preserved." >&2
  exit 1
fi

echo "deploy-vm tests passed"
