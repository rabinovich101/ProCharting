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
if [[ -n "${DEPLOY_TEST_OBSERVABILITY_CAPTURE:-}" &&
  "$*" == *"services/market-data/docker-compose.yml"* && "$*" == *" config"* ]]; then
  printf '%s' "${OBSERVABILITY_TOKEN:-}" > "$DEPLOY_TEST_OBSERVABILITY_CAPTURE"
fi
if [[ -n "${DEPLOY_TEST_RUNNING_TAG_FILE:-}" && "$*" == *" up -d --no-build"* ]]; then
  printf 'shared-images:%s|%s|%s|%s\n' "${MARKET_DATA_IMAGE:-}" \
    "${PYTHON_RUNNER_IMAGE:-}" "${SCANNER_IMAGE:-}" "${DATA_QUALITY_IMAGE:-}" >> "$DEPLOY_TEST_LOG"
  if [[ "${DEPLOY_TEST_RECOVERY_FAILURE:-}" == interrupted &&
    "${MARKET_DATA_IMAGE:-}" == *:sha-abc123 ]]; then
    kill -TERM "$PPID"
    exit 1
  fi
  if [[ "${DEPLOY_TEST_RECOVERY_FAILURE:-}" == all_services ||
    ( "${DEPLOY_TEST_RECOVERY_FAILURE:-}" == before_app &&
      "${MARKET_DATA_IMAGE:-}" == *:sha-abc123 ) ]]; then
    exit 1
  fi
fi
if [[ "${DEPLOY_TEST_DOCKER_MODE:-healthy}" == "migration_apply_fail" &&
  "$*" == *"compose exec -T db psql"* && "$*" != *" -q"* ]]; then
  exit 1
fi
if [[ "${DEPLOY_TEST_DOCKER_MODE:-healthy}" == "migration_reload_fail" &&
  "$*" == *"notify pgrst"* ]]; then
  exit 1
fi
# PostgreSQL cancels a migration statement, once or on every attempt: as a deadlock victim, after
# waiting PROCHARTS_MIGRATION_LOCK_TIMEOUT for a lock, or at its statement timeout.
case "${DEPLOY_TEST_DOCKER_MODE:-healthy}" in
  migration_deadlock_*) migration_cancel_error='deadlock detected' ;;
  migration_lock_timeout_*) migration_cancel_error='canceling statement due to lock timeout' ;;
  migration_statement_timeout_*) migration_cancel_error='canceling statement due to statement timeout' ;;
  *) migration_cancel_error='' ;;
esac
if [[ -n "$migration_cancel_error" &&
  "$*" == *"compose exec -T db psql"* && "$*" != *" -q"* && "$*" != *"notify pgrst"* ]] &&
  [[ "$DEPLOY_TEST_DOCKER_MODE" == *_always || ! -e "$DEPLOY_TEST_LOG.migration-canceled" ]]; then
  : > "$DEPLOY_TEST_LOG.migration-canceled"
  echo "ERROR:  $migration_cancel_error" >&2
  exit 3
fi

if [[ "${DEPLOY_TEST_RECOVERY_FAILURE:-}" == post_migration &&
  "$*" == *"compose exec -T db psql"* && "$*" != *" -q"* ]] &&
  grep -Fq 'shared-images:ghcr.io/rabinovich101/procharting-market-data:sha-abc123|' "$DEPLOY_TEST_LOG"; then
  exit 1
fi
# --- blue-green surface -------------------------------------------------
# The stub can expose one slot (`DEPLOY_TEST_ACTIVE_SLOT=blue`) or both
# (`DEPLOY_TEST_RUNNING_SLOTS=blue,green`) so interrupted drains are testable.
case "$1" in
  ps)
    slot=""
    [[ "$*" == *"procharts-app-blue"* ]] && slot=blue
    [[ "$*" == *"procharts-app-green"* ]] && slot=green
    running_slots=",${DEPLOY_TEST_RUNNING_SLOTS:-${DEPLOY_TEST_ACTIVE_SLOT:-none}},"
    if [[ -n "$slot" && "$running_slots" == *",${slot},"* ]]; then
      printf 'containerid123\n'
    fi
    exit 0
    ;;
  inspect)
    # Compose containers the reuse surface below invented, answered before the
    # app-slot cases so an app tag lookup keeps its existing meaning.
    if [[ "$*" == *-reuse-container ]]; then
      reuse_args="$*"
      reuse_service="${reuse_args##* }"
      reuse_service="${reuse_service%-reuse-container}"
      case "$*" in
        *com.docker.compose.config-hash*) printf 'config-hash-%s\n' "$reuse_service" ;;
        *'{{.Config.Image}}'*) printf 'ghcr.io/rabinovich101/procharting-%s:running\n' "$reuse_service" ;;
        *'{{.Image}}'*) printf 'sha256:running-%s\n' "$reuse_service" ;;
      esac
      exit 0
    fi
    case "$*" in
      *procharts-app-blue*) printf '%s\n' "${DEPLOY_TEST_BLUE_TAG:-${DEPLOY_TEST_ACTIVE_TAG:-}}" ;;
      *procharts-app-green*) printf '%s\n' "${DEPLOY_TEST_GREEN_TAG:-${DEPLOY_TEST_ACTIVE_TAG:-}}" ;;
      *) printf '%s\n' "${DEPLOY_TEST_ACTIVE_TAG:-}" ;;
    esac
    exit 0
    ;;
  image)
    # `docker image inspect` feeds the content signature deploy-vm.sh compares.
    # In `match` every running container and its release target hash the same;
    # in `image_changed` only the running side carries the stale layer.
    if [[ "${DEPLOY_TEST_REUSE_MODE:-off}" == "image_changed" && "$*" == *sha256:running-* ]]; then
      printf '[{"Architecture":"amd64","Os":"linux","RootFS":{"Layers":["sha256:stale"]},"Config":{}}]\n'
    else
      printf '[{"Architecture":"amd64","Os":"linux","RootFS":{"Layers":["sha256:shared"]},"Config":{}}]\n'
    fi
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
    if [[ -n "${DEPLOY_TEST_RUNNING_TAG_FILE:-}" && "$*" == *"--name procharts-app-"* ]]; then
      for arg in "$@"; do
        if [[ "$arg" == procharts.release.tag=* ]]; then
          printf '%s\n' "${arg#procharts.release.tag=}" > "$DEPLOY_TEST_RUNNING_TAG_FILE"
        fi
      done
    fi
    if [[ "$*" == *"omitYahooIntradayLiveQuote"* &&
      "${DEPLOY_TEST_DOCKER_MODE:-healthy}" == "legacy_market_data" ]]; then
      exit 1
    fi
    [[ "${DEPLOY_TEST_DOCKER_MODE:-healthy}" == "app_run_fail" ]] && exit 1
    exit 0
    ;;
  rm)
    exit 0
    ;;
esac

# A changed infra/redis definition hashes differently from the running Redis.
if [[ "${DEPLOY_TEST_REDIS_MODE:-healthy}" == changed* &&
  "$*" == *"infra/redis/docker-compose.yml config --hash redis" ]]; then
  printf 'redis\tconfig-hash-redis-changed\n'
  exit 0
fi

# --- release-reuse surface ----------------------------------------------
# Only reachable with DEPLOY_TEST_REUSE_MODE set: without it no Compose service
# reports a running container, which is what keeps the cases above on the full
# deploy path.
if [[ "${DEPLOY_TEST_REUSE_MODE:-off}" != "off" ]]; then
  reuse_args="$*"
  reuse_service="${reuse_args##* }"
  case "$*" in
    *" ps --status running -q "*)
      printf '%s-reuse-container\n' "$reuse_service"
      exit 0
      ;;
    *" config --hash "*)
      printf '%s\tconfig-hash-%s\n' "$reuse_service" "$reuse_service"
      exit 0
      ;;
  esac
fi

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
if [[ "${DEPLOY_TEST_REDIS_MODE:-healthy}" == *up_fail &&
  "$*" == *"infra/redis/docker-compose.yml up "* ]]; then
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
case "${DEPLOY_TEST_CADDY_MODE:-healthy}:$1" in
  adapt_fail:adapt) exit 1 ;;
  reload_fail:reload) exit 1 ;;
  reload_once_fail:reload)
    reloads="$(grep -c '^caddy reload ' "$DEPLOY_TEST_LOG" || true)"
    ((reloads == 1)) && exit 1
    ;;
esac
if [[ "$1" == "reload" ]]; then
  config=""
  while (($# > 0)); do
    if [[ "$1" == "--config" ]]; then
      config="$2"
      break
    fi
    shift
  done
  backend_port="$(sed -nE 's/^[[:space:]]*reverse_proxy[[:space:]]+127\.0\.0\.1:([0-9]+).*/\1/p' "$config")"
  [[ -n "$backend_port" ]] && printf '%s\n' "$backend_port" > "$DEPLOY_TEST_CADDY_STATE_FILE"
fi
exit 0
STUB

cat > "$TEST_ROOT/bin/curl" <<'STUB'
#!/usr/bin/env bash
url="${*: -1}"
printf 'curl %s\n' "$*" >> "$DEPLOY_TEST_LOG"
# Real curl prints an HTTP error response, status line and body, and exits 0;
# only `-f`/`--fail` turns it into exit 22 and discards the body. The scanner
# probe dropped `-f` to read that body, so the scanner modes answer the way curl
# would for whichever form the caller used.
fails_on_http_error=0
for arg in "$@"; do
  [[ "$arg" == --fail || "$arg" =~ ^-[A-Za-z]*f[A-Za-z]*$ ]] && fails_on_http_error=1
done
answer_http_error() {
  ((fails_on_http_error)) && exit 22
  printf 'HTTP/1.1 %s\r\nContent-Type: application/json\r\n\r\n%s\n' "$1" "$2"
  exit 0
}
# The app's generic scanner failure, and the engine's busy refusal as the app
# reports it: a 502 carrying the engine's own message.
scanner_unavailable_body='{"error":{"code":"UNAVAILABLE","message":"Scanner data is temporarily unavailable."},"warnings":[]}'
scanner_busy_body='{"error":{"code":"UNAVAILABLE","message":"The scanner is busy. Try again shortly."},"warnings":["The scanner is busy. Try again shortly."]}'
if [[ "${DEPLOY_TEST_CURL_MODE:-healthy}" == late_stock_failure &&
  "$url" == http://127.0.0.1:3000/api/stocks\?* &&
  ( -z "${DEPLOY_TEST_RUNNING_TAG_FILE:-}" ||
    "$(cat "$DEPLOY_TEST_RUNNING_TAG_FILE")" == sha-abc123 ) ]]; then
  checks="$(grep -c 'http://127.0.0.1:3000/api/stocks?' "$DEPLOY_TEST_LOG" || true)"
  # Both initial public series passed; the post-drain stock read now times out.
  ((checks > 2)) && exit 28
fi
# A cold slot answers the candle route 502 for a few seconds and 200 after that.
# `DEPLOY_TEST_STOCK_FLAKY_FAILURES` counts how many of the first reads fail, so a
# gate that retries reaches the healthy answer and one that does not cannot.
if [[ "${DEPLOY_TEST_CURL_MODE:-healthy}" == stock_flaky && "$url" == *"/api/stocks?"* ]]; then
  attempts=0
  [[ -f "${DEPLOY_TEST_STOCK_ATTEMPT_FILE:-}" ]] && attempts="$(cat "$DEPLOY_TEST_STOCK_ATTEMPT_FILE")"
  attempts=$((attempts + 1))
  printf '%s\n' "$attempts" > "$DEPLOY_TEST_STOCK_ATTEMPT_FILE"
  ((attempts <= ${DEPLOY_TEST_STOCK_FLAKY_FAILURES:-1})) && exit 22
fi
# The scanner mirror of stock_flaky: a scan that errors for the first few reads
# and then answers. `DEPLOY_TEST_SCANNER_FLAKY_FAILURES` counts the failures.
if [[ "${DEPLOY_TEST_CURL_MODE:-healthy}" == scanner_flaky && "$url" == *"/api/scanner?"* ]]; then
  attempts=0
  [[ -f "${DEPLOY_TEST_SCANNER_ATTEMPT_FILE:-}" ]] && attempts="$(cat "$DEPLOY_TEST_SCANNER_ATTEMPT_FILE")"
  attempts=$((attempts + 1))
  printf '%s\n' "$attempts" > "$DEPLOY_TEST_SCANNER_ATTEMPT_FILE"
  ((attempts <= ${DEPLOY_TEST_SCANNER_FLAKY_FAILURES:-1})) &&
    answer_http_error '502 Bad Gateway' "$scanner_unavailable_body"
fi
# A scan that answers correctly, just too slowly -- what an algo-version rebuild
# does to the engine. `DEPLOY_TEST_SCANNER_SLOW_RESPONSES` is how many of the
# first reads drag before the engine comes back up to speed.
if [[ "${DEPLOY_TEST_CURL_MODE:-healthy}" == scanner_slow && "$url" == *"/api/scanner?"* ]]; then
  attempts=0
  [[ -f "${DEPLOY_TEST_SCANNER_ATTEMPT_FILE:-}" ]] && attempts="$(cat "$DEPLOY_TEST_SCANNER_ATTEMPT_FILE")"
  attempts=$((attempts + 1))
  printf '%s\n' "$attempts" > "$DEPLOY_TEST_SCANNER_ATTEMPT_FILE"
  ((attempts <= ${DEPLOY_TEST_SCANNER_SLOW_RESPONSES:-999})) &&
    sleep "${DEPLOY_TEST_SCANNER_SLOW_SECONDS:-2}"
fi
# Neither of the two above: a rebuild that puts some scans past the abort
# ceiling and answers others, late. `DEPLOY_TEST_SCANNER_BROWNOUT_FAILURES`
# counts the reads that never answer before the late ones start.
if [[ "${DEPLOY_TEST_CURL_MODE:-healthy}" == scanner_brownout && "$url" == *"/api/scanner?"* ]]; then
  attempts=0
  [[ -f "${DEPLOY_TEST_SCANNER_ATTEMPT_FILE:-}" ]] && attempts="$(cat "$DEPLOY_TEST_SCANNER_ATTEMPT_FILE")"
  attempts=$((attempts + 1))
  printf '%s\n' "$attempts" > "$DEPLOY_TEST_SCANNER_ATTEMPT_FILE"
  # Past the ceiling is curl's own timeout, exit 28, with nothing to print.
  ((attempts <= ${DEPLOY_TEST_SCANNER_BROWNOUT_FAILURES:-1})) && exit 28
  sleep "${DEPLOY_TEST_SCANNER_SLOW_SECONDS:-2}"
fi
# The 2026-10-02 gate: each scan the app abandoned at its 20s abort kept an
# engine slot, so the first reads time out and every later one is refused as
# busy. `DEPLOY_TEST_SCANNER_LEAK_TIMEOUTS` counts the timeouts.
if [[ "${DEPLOY_TEST_CURL_MODE:-healthy}" == scanner_slot_leak && "$url" == *"/api/scanner?"* ]]; then
  attempts=0
  [[ -f "${DEPLOY_TEST_SCANNER_ATTEMPT_FILE:-}" ]] && attempts="$(cat "$DEPLOY_TEST_SCANNER_ATTEMPT_FILE")"
  attempts=$((attempts + 1))
  printf '%s\n' "$attempts" > "$DEPLOY_TEST_SCANNER_ATTEMPT_FILE"
  ((attempts <= ${DEPLOY_TEST_SCANNER_LEAK_TIMEOUTS:-2})) && exit 28
  answer_http_error '502 Bad Gateway' "$scanner_busy_body"
fi
# A shared service that still answers /health, just slower than the app slot
# that is about to gate it will wait. The stub honours --max-time the way curl
# does -- exit 28 -- so a probe carrying no deadline reads it as healthy and one
# carrying the app's budget does not.
if [[ "${DEPLOY_TEST_CURL_MODE:-healthy}" == slow_shared_health && "$url" == *"/health" ]]; then
  budget=""
  prev=""
  for arg in "$@"; do
    [[ "$prev" == "--max-time" ]] && budget="$arg"
    prev="$arg"
  done
  if [[ -n "$budget" ]] && ((budget <= ${DEPLOY_TEST_SLOW_HEALTH_SECONDS:-5})); then
    exit 28
  fi
  printf '{"ok":true}\n'
  exit 0
fi
if [[ "${DEPLOY_TEST_CURL_MODE:-healthy}" == empty_public &&
  "$url" == http://127.0.0.1:3000/* &&
  "$*" == *"--header Host: procharts.thefiscalwire.com"* ]]; then
  exit 0
fi
if [[ "${DEPLOY_TEST_CURL_MODE:-healthy}" == host_matcher_empty &&
  "$url" == http://127.0.0.1:3000/* &&
  "$*" == *"--header Host: procharts.thefiscalwire.com"* &&
  -f "${DEPLOY_TEST_ACTIVE_CADDYFILE:-}" ]] &&
  grep -Fq 'http://127.0.0.1:3000 {' "$DEPLOY_TEST_ACTIVE_CADDYFILE"; then
  exit 0
fi
case "${DEPLOY_TEST_CURL_MODE:-healthy}:$url" in
  *:http://127.0.0.1:2019/config/)
    printf '{"apps":{"http":{"servers":{"test":{"routes":[{"handle":[{"upstreams":[{"dial":"127.0.0.1:%s"}]}]}]}}}}}\n' \
      "$(cat "$DEPLOY_TEST_CADDY_STATE_FILE")"
    ;;
  service_down:*) exit 7 ;;
  public_down:http://127.0.0.1:3000/*) exit 7 ;;
  public_wrong_sha:http://127.0.0.1:3000/api/health) printf '{"status":"ok","sha":"someoneelse"}\n' ;;
  invalid_universe:*/health) printf '{"ok":true}\n' ;;
  invalid_universe:*/backtests/universe*) printf '{"symbols":[],"total":0,"version":"test"}\n' ;;
  truncated_universe:*/health) printf '{"ok":true}\n' ;;
  truncated_universe:*/backtests/universe*) printf '{"symbols":[{"symbol":"A"}],"total":1,"version":"test"}\n' ;;
  wrong_snapshot:*/health) printf '{"ok":true}\n' ;;
  wrong_snapshot:*/backtests/universe*)
    printf '{"symbols":[{"symbol":"A"}],"total":%s,"version":"us-0000000000000000","hash":"%064d"}\n' "$DEPLOY_TEST_EXPECTED_TOTAL" 0
    ;;
  app_universe_down:*/api/backtester/universe*) exit 7 ;;
  stock_pending:*/api/stocks\?*) exit 22 ;;
  stock_empty:*/api/stocks\?*) printf 'HTTP/1.1 200 OK\r\nX-Candle-Confirmed: true\r\n\r\n[]\n' ;;
  stock_error_body:*/api/stocks\?*) printf 'HTTP/1.1 200 OK\r\nX-Candle-Confirmed: true\r\n\r\n{"error":"Stock history is being adjusted."}\n' ;;
  stock_unconfirmed:*/api/stocks\?*) printf 'HTTP/1.1 200 OK\r\nX-Candle-Confirmed: false\r\nX-Market-Data-Refresh: degraded\r\n\r\n[[1700000000000,100,102,99,101,1000]]\n' ;;
  *:*/api/stocks\?*) printf 'HTTP/1.1 200 OK\r\nX-Candle-Confirmed: true\r\n\r\n[[1700000000000,100,102,99,101,1000]]\n' ;;
  data_quality_down:*:8095/health) exit 22 ;;
  scanner_down:*/api/scanner\?*) answer_http_error '502 Bad Gateway' "$scanner_unavailable_body" ;;
  scanner_busy:*/api/scanner\?*) answer_http_error '502 Bad Gateway' "$scanner_busy_body" ;;
  # The engine's own refusal, in the engine's string-form error body.
  scanner_busy_429:*/api/scanner\?*)
    answer_http_error '429 Too Many Requests' '{"error":"The scanner is busy. Try again shortly."}'
    ;;
  scanner_pending:*/api/scanner\?*)
    printf 'HTTP/1.1 202 Accepted\r\nRetry-After: 2\r\n\r\n{"status":"pending","message":"Custom SNR levels are being calculated."}\n'
    ;;
  # A 202 whose body would pass every content check: the status line is the only
  # thing that can reject it, so this is what proves the status line is read.
  scanner_pending_rows:*/api/scanner\?*)
    printf 'HTTP/1.1 202 Accepted\r\n\r\n{"rows":[{"symbol":"AAPL","price":231.4}],"total":1}\n'
    ;;
  scanner_empty:*/api/scanner\?*) printf 'HTTP/1.1 200 OK\r\n\r\n{"rows":[],"total":0}\n' ;;
  scanner_malformed:*/api/scanner\?*)
    printf 'HTTP/1.1 200 OK\r\n\r\n{"rows":[{"symbol":"AAPL"}],"total":1}\n'
    ;;
  *:*/api/scanner\?*)
    printf 'HTTP/1.1 200 OK\r\n\r\n{"rows":[{"symbol":"AAPL","price":231.4}],"total":1,"offset":0,"limit":20,"updatedAt":1700000000000,"warnings":[]}\n'
    ;;
  not_ready:*/api/ready) exit 22 ;;
  *:*/api/ready) printf '{"status":"ready"}\n' ;;
  wrong_sha:*/api/health) printf '{"status":"ok","sha":"someoneelse"}\n' ;;
  *:*/api/health)
    reported_sha="${DEPLOY_TEST_REPORTED_SHA:-abc123}"
    if [[ -n "${DEPLOY_TEST_RUNNING_TAG_FILE:-}" ]]; then
      reported_sha="$(cat "$DEPLOY_TEST_RUNNING_TAG_FILE")"
      reported_sha="${reported_sha#sha-}"
    fi
    printf '{"status":"ok","sha":"%s"}\n' "$reported_sha"
    ;;
  *:*/health) printf '{"ok":true}\n' ;;
  *:*/backtests/universe*|*:*/api/backtester/universe*)
    printf '{"symbols":[{"symbol":"A"}],"total":%s,"version":"%s","hash":"%s"}\n' \
      "$DEPLOY_TEST_EXPECTED_TOTAL" "$DEPLOY_TEST_EXPECTED_VERSION" "$DEPLOY_TEST_EXPECTED_HASH"
    ;;
  *:*) printf '<html>ok</html>\n' ;;
esac
STUB

cat > "$TEST_ROOT/bin/pm2" <<'STUB'
#!/usr/bin/env bash
printf 'pm2 %s\n' "$*" >> "$DEPLOY_TEST_LOG"
if [[ "$1" == "describe" && "${DEPLOY_TEST_PM2_NAME:-none}" != "$2" ]]; then
  exit 1
fi
exit 0
STUB

chmod +x "$TEST_ROOT/bin/docker" "$TEST_ROOT/bin/curl" "$TEST_ROOT/bin/caddy" "$TEST_ROOT/bin/pm2"

export PATH="$TEST_ROOT/bin:$PATH"
export DEPLOY_TEST_LOG="$TEST_ROOT/deploy.log"
export DEPLOY_TEST_CADDY_STATE_FILE="$TEST_ROOT/caddy-backend"
export PROCHARTING_SUPABASE_RUNTIME_DIR="$TEST_ROOT/runtime"
export PROCHARTS_ENV_FILE="$TEST_ROOT/app.env"
export PROCHARTS_MARKET_DATA_BUILD_ATTEMPTS=3
export PROCHARTS_MARKET_DATA_BUILD_RETRY_DELAY_SECONDS=0
export PROCHARTS_APP_PULL_RETRY_DELAY_SECONDS=0
export PROCHARTS_MARKET_DATA_HEALTH_ATTEMPTS=1
export PROCHARTS_HEALTH_RETRY_DELAY_SECONDS=0
export PROCHARTS_CANDLE_PROBE_RETRY_DELAY_SECONDS=0
export PROCHARTS_SCANNER_PROBE_RETRY_DELAY_SECONDS=0
export DEPLOY_TEST_STOCK_ATTEMPT_FILE="$TEST_ROOT/stock-attempts"
export DEPLOY_TEST_SCANNER_ATTEMPT_FILE="$TEST_ROOT/scanner-attempts"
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

# A generic app variable must not overwrite the internal Caddy Host after the
# runtime env is sourced; only the namespaced operator setting is accepted.
PUBLIC_HOST='invalid.example.test/path'
unset PROCHARTS_PUBLIC_HOST
configure_caddy_public_host
[[ "$CADDY_PUBLIC_HOST" == procharts.thefiscalwire.com ]]
PROCHARTS_PUBLIC_HOST='https://invalid.example.test'
if configure_caddy_public_host; then
  echo "Expected an invalid namespaced public Host to be rejected." >&2
  exit 1
fi
unset PROCHARTS_PUBLIC_HOST
configure_caddy_public_host

assert_log_contains() {
  if ! grep -Fq -- "$1" "$DEPLOY_TEST_LOG"; then
    echo "Expected deploy log to contain: $1" >&2
    exit 1
  fi
}

assert_log_absent() {
  if grep -Fq -- "$1" "$DEPLOY_TEST_LOG"; then
    echo "Expected deploy log NOT to contain: $1" >&2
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

assert_log_before() {
  local first="$1" second="$2" first_line second_line
  first_line="$(grep -nF -- "$first" "$DEPLOY_TEST_LOG" | head -n 1 | cut -d: -f1 || true)"
  second_line="$(grep -nF -- "$second" "$DEPLOY_TEST_LOG" | head -n 1 | cut -d: -f1 || true)"
  if [[ -z "$first_line" || -z "$second_line" || "$first_line" -ge "$second_line" ]]; then
    echo "Expected '$first' before '$second' in the deploy log." >&2
    exit 1
  fi
}

# The generic command remains convenient for local setup, while the VM path
# can hold data repairs until their canonicalizing service is healthy.
: > "$DEPLOY_TEST_LOG"
pre_migration_output="$(
  PROCHARTING_SUPABASE_RUNTIME_DIR="$TEST_ROOT/runtime" \
    sh "$REPO_ROOT/infra/supabase/scripts/supabase.sh" migrate pre-market-data
)"
if [[ "$pre_migration_output" != *"Applying 024_market_candles_period_unique.sql..."* ]]; then
  echo "Expected the pre-market-data phase to apply ordinary migrations." >&2
  exit 1
fi
if [[ "$pre_migration_output" == *"post-market-data.sql"* ]]; then
  echo "The pre-market-data phase applied a deferred data migration." >&2
  exit 1
fi

: > "$DEPLOY_TEST_LOG"
post_migration_output="$(
  PROCHARTING_SUPABASE_RUNTIME_DIR="$TEST_ROOT/runtime" \
    sh "$REPO_ROOT/infra/supabase/scripts/supabase.sh" migrate post-market-data
)"
if [[ "$post_migration_output" != \
  *"Applying 025_market_candles_intraday_live_quote_cleanup.post-market-data.sql..."* ]]; then
  echo "Expected the post-market-data phase to apply migration 025." >&2
  exit 1
fi
if [[ "$post_migration_output" == *"Applying 024_market_candles_period_unique.sql..."* ]]; then
  echo "The post-market-data phase replayed an ordinary schema migration." >&2
  exit 1
fi
: > "$DEPLOY_TEST_LOG"
all_migration_output="$(
  PROCHARTING_SUPABASE_RUNTIME_DIR="$TEST_ROOT/runtime" \
    sh "$REPO_ROOT/infra/supabase/scripts/supabase.sh" migrate
)"
if [[ "$all_migration_output" != *"Applying 024_market_candles_period_unique.sql..."* ||
  "$all_migration_output" != \
    *"Applying 025_market_candles_intraday_live_quote_cleanup.post-market-data.sql..."* ]]; then
  echo "Expected the default migration phase to retain local all-phase behavior." >&2
  exit 1
fi
if PROCHARTING_SUPABASE_RUNTIME_DIR="$TEST_ROOT/runtime" \
  sh "$REPO_ROOT/infra/supabase/scripts/supabase.sh" migrate unknown-phase >/dev/null 2>&1; then
  echo "Expected an unknown migration phase to fail closed." >&2
  exit 1
fi

# Load the migration helper functions without running a command so the ledger
# decisions can be exercised against the same Docker stub as the deployer.
# shellcheck disable=SC1090
source "$REPO_ROOT/infra/supabase/scripts/supabase.sh" help >/dev/null
SCRIPT_DIR="$REPO_ROOT/infra/supabase/scripts"
SUPABASE_DIR="$REPO_ROOT/infra/supabase"
MIGRATIONS_DIR="$SUPABASE_DIR/migrations"
RUNTIME_DIR="$TEST_ROOT/runtime"

# Production recorded these fingerprints with the phase-replay runner, whose bytes
# phase-fingerprint-runner.sh.txt keeps. The first deploy of the per-file ledger imports them, so
# the first 52 pre-market-data files and 025 must keep reproducing them until then. Delete this
# check with that file once production records applied_migrations.
if [[ "$(migration_phase_fingerprint pre-market-data 52)" != \
  3a90b761276d92de6d17712d8cd973e485baca665252bb56b15a154c675ab610 ||
  "$(migration_phase_fingerprint post-market-data 1)" != \
  1ecc43ac0ebed9df6a8eb2dee6ec6b1f74cda60c45faf280724e83bca12a1ac1 ]]; then
  echo "Expected the migration files to reproduce production's phase-replay fingerprints." >&2
  exit 1
fi

# "file_name sha256" for every file of a phase, as list_applied_migrations prints them.
phase_migration_ledger() {
  local phase="$1" migration migration_name
  for migration in "$MIGRATIONS_DIR"/*.sql; do
    migration_name="$(basename "$migration")"
    migration_matches_phase "$phase" "$migration_name" || continue
    printf '%s %s\n' "$migration_name" "$(sha256_stream < "$migration")"
  done
}

# The Docker stub keeps no rows, so these tests read and record the ledger through a file.
fake_applied_migrations="$TEST_ROOT/applied-migrations"
use_fake_applied_migrations() {
  list_applied_migrations() { cat "$fake_applied_migrations"; }
  record_applied_migrations() { tr ' ' '\n' <<< "$1" | grep -v '^$' | tr ':' ' ' >> "$fake_applied_migrations"; }
}
pre_migration_count="$(phase_migration_ledger pre-market-data | wc -l | tr -d ' ')"
last_pre_migration="$(phase_migration_ledger pre-market-data | tail -n 1 | cut -d' ' -f1)"

phase_migration_ledger pre-market-data > "$fake_applied_migrations"
migration_skip_output="$(
  use_fake_applied_migrations
  apply_migrations pre-market-data
)"
if [[ "$migration_skip_output" != *"migrations unchanged; already applied."* ||
  "$migration_skip_output" == *"Applying "* ]]; then
  echo "Expected an unchanged migration phase to skip historical SQL." >&2
  exit 1
fi

migration_force_output="$(
  use_fake_applied_migrations
  PROCHARTS_MIGRATION_FORCE=1 apply_migrations pre-market-data
)"
if [[ "$(grep -c '^Applying ' <<< "$migration_force_output")" != "$pre_migration_count" ]]; then
  echo "Expected the migration force control to run every file of the phase." >&2
  exit 1
fi

# A new file runs alone.
phase_migration_ledger pre-market-data | sed '$d' > "$fake_applied_migrations"
migration_new_file_output="$(
  use_fake_applied_migrations
  apply_migrations pre-market-data
)"
if [[ "$(grep -c '^Applying ' <<< "$migration_new_file_output")" != 1 ||
  "$migration_new_file_output" != *"Applying $last_pre_migration..."* ]] ||
  ! grep -Fqx "$(phase_migration_ledger pre-market-data | tail -n 1)" "$fake_applied_migrations"; then
  echo "Expected only the new migration to run and be recorded." >&2
  exit 1
fi

# An edited file runs again with every later file of the phase, and nothing before it.
phase_migration_ledger pre-market-data |
  sed "s/^006_market_data_candles\.sql .*/006_market_data_candles.sql $(printf '%064d' 0)/" \
    > "$fake_applied_migrations"
migration_edited_output="$(
  use_fake_applied_migrations
  apply_migrations pre-market-data
)"
if [[ "$migration_edited_output" != *"Applying 006_market_data_candles.sql..."* ||
  "$migration_edited_output" != *"Applying $last_pre_migration..."* ||
  "$migration_edited_output" == *"Applying 005_proscript_indicators.sql..."* ]]; then
  echo "Expected an edited migration to run with every later file of its phase." >&2
  exit 1
fi

# A database the phase-replay runner migrated: its fingerprint covers every file but the last, as
# after a release that added one migration. The covered files are recorded without running.
: > "$fake_applied_migrations"
recorded_prefix_fingerprint="$(migration_phase_fingerprint pre-market-data "$((pre_migration_count - 1))")"
migration_import_output="$(
  use_fake_applied_migrations
  recorded_migration_phase_fingerprint() { printf '%s\n' "$recorded_prefix_fingerprint"; }
  apply_migrations pre-market-data
)"
if [[ "$migration_import_output" != \
  *"Recorded $((pre_migration_count - 1)) pre-market-data migrations from the phase-replay fingerprint without running them."* ||
  "$(grep -c '^Applying ' <<< "$migration_import_output")" != 1 ||
  "$migration_import_output" != *"Applying $last_pre_migration..."* ]] ||
  [[ "$(sort -u "$fake_applied_migrations")" != "$(phase_migration_ledger pre-market-data | sort)" ]]; then
  echo "Expected the phase-replay fingerprint to record its files and run only the newer one." >&2
  exit 1
fi

# Production's first deploy of the ledger: both fingerprints cover every file of their phase, so
# every file is recorded and none runs.
: > "$fake_applied_migrations"
: > "$DEPLOY_TEST_LOG"
production_import_output="$(
  use_fake_applied_migrations
  recorded_migration_phase_fingerprint() {
    if [[ "$1" == pre-market-data ]]; then
      echo 3a90b761276d92de6d17712d8cd973e485baca665252bb56b15a154c675ab610
    elif [[ "$1" == post-market-data ]]; then
      echo 1ecc43ac0ebed9df6a8eb2dee6ec6b1f74cda60c45faf280724e83bca12a1ac1
    fi
  }
  apply_migrations pre-market-data
  apply_migrations post-market-data
)"
if [[ "$production_import_output" != *"Recorded 52 pre-market-data migrations from the phase-replay fingerprint without running them."* ||
  "$production_import_output" != *"Recorded 1 post-market-data migrations from the phase-replay fingerprint without running them."* ||
  "$(grep -c 'migrations unchanged; already applied.' <<< "$production_import_output")" != 2 ||
  "$production_import_output" == *"Applying "* ]] ||
  [[ "$(wc -l < "$fake_applied_migrations" | tr -d ' ')" != 53 ]]; then
  echo "Expected production's first deploy to record 52 + 1 migrations and run none." >&2
  exit 1
fi

# An import that fails to record runs and records nothing, so the next run imports again rather
# than replaying the files it missed.
: > "$fake_applied_migrations"
if (
  use_fake_applied_migrations
  record_applied_migrations() { return 1; }
  recorded_migration_phase_fingerprint() { printf '%s\n' "$recorded_prefix_fingerprint"; }
  apply_migrations pre-market-data
) > "$TEST_ROOT/failed-import.out" 2>&1; then
  echo "Expected a failed import to fail the phase." >&2
  exit 1
fi
if grep -q '^Applying ' "$TEST_ROOT/failed-import.out" || [[ -s "$fake_applied_migrations" ]]; then
  echo "Expected a failed import to run and record nothing." >&2
  exit 1
fi

# A fingerprint that matches no prefix of today's files stops the phase without running anything;
# the force control runs every file instead.
: > "$fake_applied_migrations"
if migration_mismatch_output="$(
  use_fake_applied_migrations
  recorded_migration_phase_fingerprint() { printf '%064d\n' 0; }
  apply_migrations pre-market-data 2>&1
)"; then
  echo "Expected an unknown phase-replay fingerprint to stop the phase." >&2
  exit 1
fi
if [[ "$migration_mismatch_output" != *"matches no prefix of today's migration files"* ||
  "$migration_mismatch_output" == *"Applying "* ]] || [[ -s "$fake_applied_migrations" ]]; then
  echo "Expected an unknown phase-replay fingerprint to run and record nothing." >&2
  exit 1
fi
migration_mismatch_force_output="$(
  use_fake_applied_migrations
  recorded_migration_phase_fingerprint() { printf '%064d\n' 0; }
  PROCHARTS_MIGRATION_FORCE=1 apply_migrations pre-market-data
)"
if [[ "$(grep -c '^Applying ' <<< "$migration_mismatch_force_output")" != "$pre_migration_count" ]]; then
  echo "Expected the force control to run every file despite an unknown fingerprint." >&2
  exit 1
fi

# Every file waits at most PROCHARTS_MIGRATION_LOCK_TIMEOUT for a lock.
: > "$DEPLOY_TEST_LOG"
: > "$fake_applied_migrations"
(
  use_fake_applied_migrations
  apply_migrations post-market-data >/dev/null
)
if ! grep -Fq "set lock_timeout = '5s'" "$DEPLOY_TEST_LOG"; then
  echo "Expected each migration file to run with a 5s lock timeout." >&2
  exit 1
fi
: > "$DEPLOY_TEST_LOG"
: > "$fake_applied_migrations"
(
  use_fake_applied_migrations
  PROCHARTS_MIGRATION_LOCK_TIMEOUT=750ms apply_migrations pre-market-data >/dev/null
)
if [[ "$(grep -Fc -- "-c set lock_timeout = '750ms' -f -" "$DEPLOY_TEST_LOG")" != "$pre_migration_count" ]]; then
  echo "Expected PROCHARTS_MIGRATION_LOCK_TIMEOUT to be set before every migration file." >&2
  exit 1
fi
if (
  PROCHARTS_MIGRATION_LOCK_TIMEOUT="5s'; select 1; --"
  apply_migrations post-market-data
) >/dev/null 2>&1; then
  echo "Expected a malformed lock timeout to be refused." >&2
  exit 1
fi

: > "$fake_applied_migrations"
if (
  use_fake_applied_migrations
  export DEPLOY_TEST_DOCKER_MODE=migration_apply_fail
  apply_migrations pre-market-data
); then
  echo "Expected a failed migration file to fail the phase." >&2
  exit 1
fi
if [[ -s "$fake_applied_migrations" ]]; then
  echo "A failed migration phase still recorded its files." >&2
  exit 1
fi

# A deadlock victim or a statement past its lock timeout rolls back, and every migration file is
# replayable, so the deployer runs the phase again; failing on every attempt still fails it.
: > "$DEPLOY_TEST_LOG"
rm -f "$DEPLOY_TEST_LOG.migration-canceled"
deadlock_retry_output="$(
  export DEPLOY_TEST_DOCKER_MODE=migration_deadlock_once
  MIGRATION_RETRY_SECONDS=0
  PROCHARTING_SUPABASE_RUNTIME_DIR="$TEST_ROOT/runtime" run_supabase_migrations pre-market-data
)"
if [[ "$deadlock_retry_output" != \
  *"Supabase pre-market-data migrations lost a deadlock or a lock wait; retrying in 0s (attempt 2 of 3)..."* ]] ||
  ! grep -Fq "applied_migration_entries=" "$DEPLOY_TEST_LOG"; then
  echo "Expected a deadlocked migration phase to run again and record its files." >&2
  exit 1
fi

: > "$DEPLOY_TEST_LOG"
rm -f "$DEPLOY_TEST_LOG.migration-canceled"
lock_timeout_retry_output="$(
  export DEPLOY_TEST_DOCKER_MODE=migration_lock_timeout_once
  MIGRATION_RETRY_SECONDS=0
  PROCHARTING_SUPABASE_RUNTIME_DIR="$TEST_ROOT/runtime" run_supabase_migrations pre-market-data
)"
if [[ "$lock_timeout_retry_output" != *"lost a deadlock or a lock wait; retrying in 0s (attempt 2 of 3)..."* ]] ||
  ! grep -Fq "applied_migration_entries=" "$DEPLOY_TEST_LOG"; then
  echo "Expected a migration phase that timed out on a lock to run again and record its files." >&2
  exit 1
fi

for always_mode in migration_deadlock_always migration_lock_timeout_always; do
  : > "$DEPLOY_TEST_LOG"
  if retry_fail_output="$(
    export DEPLOY_TEST_DOCKER_MODE="$always_mode"
    MIGRATION_RETRY_SECONDS=0
    PROCHARTING_SUPABASE_RUNTIME_DIR="$TEST_ROOT/runtime" run_supabase_migrations pre-market-data
  )"; then
    echo "Expected a migration phase that fails on every attempt ($always_mode) to fail." >&2
    exit 1
  fi
  if [[ "$retry_fail_output" != *"(attempt 3 of 3)..."* ||
    "$retry_fail_output" == *"(attempt 4 of 3)"* ]] ||
    grep -Fq "applied_migration_entries=" "$DEPLOY_TEST_LOG"; then
    echo "Expected three attempts and no recorded file after $always_mode." >&2
    exit 1
  fi
done
rm -f "$DEPLOY_TEST_LOG.migration-canceled"

# A forced run repeats every file on each attempt (006's index rebuild, 025's sweep), so it is not
# retried.
: > "$DEPLOY_TEST_LOG"
rm -f "$DEPLOY_TEST_LOG.migration-canceled"
if forced_retry_output="$(
  export DEPLOY_TEST_DOCKER_MODE=migration_lock_timeout_once
  MIGRATION_RETRY_SECONDS=0
  PROCHARTS_SUPABASE_MIGRATIONS=force \
    PROCHARTING_SUPABASE_RUNTIME_DIR="$TEST_ROOT/runtime" run_supabase_migrations pre-market-data
)" || [[ "$forced_retry_output" == *"retrying in"* ]]; then
  echo "Expected a forced migration run to fail on a lock timeout without a retry." >&2
  exit 1
fi
rm -f "$DEPLOY_TEST_LOG.migration-canceled"

# Any other failure fails the phase at once, including a statement timeout: 025's whole-lake sweep
# would only time out again.
for single_failure_mode in migration_apply_fail migration_statement_timeout_always; do
  : > "$DEPLOY_TEST_LOG"
  if other_failure_output="$(
    export DEPLOY_TEST_DOCKER_MODE="$single_failure_mode"
    MIGRATION_RETRY_SECONDS=0
    PROCHARTING_SUPABASE_RUNTIME_DIR="$TEST_ROOT/runtime" run_supabase_migrations pre-market-data
  )" || [[ "$other_failure_output" == *"retrying in"* ]]; then
    echo "Expected $single_failure_mode to fail the phase without a retry." >&2
    exit 1
  fi
done
rm -f "$DEPLOY_TEST_LOG.migration-canceled"

# Files are recorded after the schema reload, so that step guards the ledger
# too: a stale PostgREST cache must be retried, not skipped forever.
: > "$fake_applied_migrations"
if (
  use_fake_applied_migrations
  export DEPLOY_TEST_DOCKER_MODE=migration_reload_fail
  apply_migrations pre-market-data
); then
  echo "Expected a failed PostgREST schema reload to fail the phase." >&2
  exit 1
fi
if [[ -s "$fake_applied_migrations" ]]; then
  echo "A failed schema reload still recorded its migration files." >&2
  exit 1
fi

: > "$DEPLOY_TEST_LOG"
if ! (
  run_supabase_migrations() {
    printf 'unexpected-post-migration\n' >> "$DEPLOY_TEST_LOG"
  }
  PROCHARTS_MARKET_DATA_DEPLOY=off
  run_post_market_data_migrations
); then
  echo "Expected a deliberately disabled market-data deploy to skip its data repair." >&2
  exit 1
fi
if grep -Fq "unexpected-post-migration" "$DEPLOY_TEST_LOG"; then
  echo "A post-market-data migration ran while market-data deployment was disabled." >&2
  exit 1
fi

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

supabase_env_source="$TEST_ROOT/supabase-env-source"
: > "$supabase_env_source"
if (
  ENV_FILE="$supabase_env_source"
  unset SUPABASE_PUBLIC_URL NEXT_PUBLIC_SUPABASE_URL SUPABASE_PUBLISHABLE_KEY
  unset NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY NEXT_PUBLIC_SUPABASE_ANON_KEY
  validate_runtime_supabase_config
); then
  echo "Expected completely missing Supabase public config to fail preflight." >&2
  exit 1
fi
printf '%s\n' 'NEXT_PUBLIC_SUPABASE_ANON_KEY=public-test-key' > "$supabase_env_source"
if (
  ENV_FILE="$supabase_env_source"
  unset SUPABASE_PUBLIC_URL NEXT_PUBLIC_SUPABASE_URL SUPABASE_PUBLISHABLE_KEY
  unset NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY NEXT_PUBLIC_SUPABASE_ANON_KEY
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
  validate_runtime_supabase_config
); then
  echo "Expected a missing Supabase public URL to fail preflight." >&2
  exit 1
fi
printf '%s\n' 'NEXT_PUBLIC_SUPABASE_URL=https://supabase.example.test' > "$supabase_env_source"
if (
  ENV_FILE="$supabase_env_source"
  unset SUPABASE_PUBLIC_URL NEXT_PUBLIC_SUPABASE_URL SUPABASE_PUBLISHABLE_KEY
  unset NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY NEXT_PUBLIC_SUPABASE_ANON_KEY
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
  validate_runtime_supabase_config
); then
  echo "Expected a missing Supabase public key to fail preflight." >&2
  exit 1
fi
printf '%s\n' \
  'NEXT_PUBLIC_SUPABASE_URL=https://supabase.example.test' \
  'NEXT_PUBLIC_SUPABASE_ANON_KEY=public-test-key' > "$supabase_env_source"
if ! (
  ENV_FILE="$supabase_env_source"
  unset SUPABASE_PUBLIC_URL NEXT_PUBLIC_SUPABASE_URL SUPABASE_PUBLISHABLE_KEY
  unset NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY NEXT_PUBLIC_SUPABASE_ANON_KEY
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
  validate_runtime_supabase_config
); then
  echo "Expected complete Supabase public config in app.env to pass preflight." >&2
  exit 1
fi
: > "$supabase_env_source"
if (
  ENV_FILE="$supabase_env_source"
  unset SUPABASE_PUBLIC_URL NEXT_PUBLIC_SUPABASE_URL SUPABASE_PUBLISHABLE_KEY
  unset NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY NEXT_PUBLIC_SUPABASE_ANON_KEY
  NEXT_PUBLIC_SUPABASE_URL="https://supabase.example.test"
  NEXT_PUBLIC_SUPABASE_ANON_KEY="public-test-key"
  validate_runtime_supabase_config
); then
  echo "Expected ambient-only Supabase config to fail the container env preflight." >&2
  exit 1
fi

# The image owns the Supabase gateway because Next freezes rewrites at build
# time. A legacy pm2-era loopback value in app.env must not override only the
# run-time readiness probe, while ordinary app settings must still cross the
# container boundary unchanged.
container_env_source="$TEST_ROOT/container-env-source"
container_env_rendered="$TEST_ROOT/container-env-rendered"
printf '%s\n' \
  'PROCHARTS_SUPABASE_PROXY_TARGET=http://127.0.0.1:8000' \
  'ORDINARY_RUNTIME_VALUE="preserved value"' > "$container_env_source"
(
  ENV_FILE="$container_env_source"
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
  render_container_env_file "$container_env_rendered"
)
if grep -Fq 'PROCHARTS_SUPABASE_PROXY_TARGET=' "$container_env_rendered"; then
  echo "A build-time Supabase target leaked into the run-time container env file." >&2
  exit 1
fi
if ! grep -Fxq 'ORDINARY_RUNTIME_VALUE=preserved value' "$container_env_rendered"; then
  echo "Expected ordinary app.env values to remain in the container env file." >&2
  exit 1
fi

# A host-oriented Supabase URL must reach Kong by its shared-network alias from
# the app container. A deliberate container-network override must pass through.
admin_supabase_env_source="$TEST_ROOT/admin-supabase-env-source"
printf '%s\n' 'SUPABASE_URL=http://10.20.30.40:8000' > "$admin_supabase_env_source"
: > "$DEPLOY_TEST_LOG"
(
  ENV_FILE="$admin_supabase_env_source"
  unset PROCHARTS_SUPABASE_CONTAINER_URL
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
  ss() { return 1; }
  start_app_container blue ghcr.io/example/procharting-app:sha-test sha-test
)
assert_log_contains '--env SUPABASE_URL=http://kong:8000'
assert_log_contains '--env PROCHARTS_PUBLIC_ORIGIN=https://procharts.thefiscalwire.com'

printf '%s\n' \
  'SUPABASE_URL=http://10.20.30.40:8000' \
  'PROCHARTS_SUPABASE_CONTAINER_URL=https://supabase.example.test' > "$admin_supabase_env_source"
: > "$DEPLOY_TEST_LOG"
(
  ENV_FILE="$admin_supabase_env_source"
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
  ss() { return 1; }
  start_app_container blue ghcr.io/example/procharting-app:sha-test sha-test
)
assert_log_contains '--env SUPABASE_URL=https://supabase.example.test'

printf '%s\n' 'NEXT_PUBLIC_SUPABASE_URL=https://supabase.example.test' > "$admin_supabase_env_source"
: > "$DEPLOY_TEST_LOG"
(
  ENV_FILE="$admin_supabase_env_source"
  unset SUPABASE_URL
  unset PROCHARTS_SUPABASE_CONTAINER_URL
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
  ss() { return 1; }
  start_app_container blue ghcr.io/example/procharting-app:sha-test sha-test
)
assert_log_contains '--env SUPABASE_URL='

: > "$DEPLOY_TEST_LOG"
DEPLOY_TEST_CURL_MODE=healthy deploy_market_data_service
assert_log_contains " pull"
assert_log_contains "omitYahooIntradayLiveQuote"
assert_log_before "omitYahooIntradayLiveQuote" "up -d --no-build --pull never --wait"
assert_log_contains "up -d --no-build --pull never --wait"
assert_log_contains "exec -T market-data node --input-type=module -e"
assert_log_contains "dist/services/market-data/src/python-runner.js"

: > "$DEPLOY_TEST_LOG"
if DEPLOY_TEST_DOCKER_MODE=legacy_market_data deploy_market_data_service; then
  echo "Expected a pre-canonicalization market-data image to fail before replacement." >&2
  exit 1
fi
assert_log_count 1 " pull"
assert_log_contains "omitYahooIntradayLiveQuote"
if grep -Fq "up -d --no-build" "$DEPLOY_TEST_LOG"; then
  echo "Compose replaced the active lake with an incompatible rollback image." >&2
  exit 1
fi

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

: > "$DEPLOY_TEST_LOG"
MARKET_DATA_URL="http://127.0.0.1:8080"
DEPLOY_TEST_CURL_MODE=healthy probe_deployed_app
assert_log_contains "--header Host: procharts.thefiscalwire.com"
if DEPLOY_TEST_CURL_MODE=empty_public probe_deployed_app; then
  echo "Expected an empty public HTTP 200 response to fail deployment." >&2
  exit 1
fi
if DEPLOY_TEST_CURL_MODE=app_universe_down probe_deployed_app; then
  echo "Expected the app proxy universe failure to fail deployment." >&2
  exit 1
fi
PROCHARTS_MARKET_DATA_DEPLOY=off DEPLOY_TEST_CURL_MODE=app_universe_down probe_deployed_app

for stock_failure in stock_pending stock_empty stock_error_body stock_unconfirmed; do
  if DEPLOY_TEST_CURL_MODE="$stock_failure" probe_deployed_app; then
    echo "Expected unavailable stock candles ($stock_failure) to fail deployment." >&2
    exit 1
  fi
done
if DEPLOY_TEST_CURL_MODE=stock_pending gate_app_container blue sha-abc123; then
  echo "Expected stock adjustment-pending responses to stop the candidate before cutover." >&2
  exit 1
fi

SCANNER_URL="http://127.0.0.1:8090"

# A cold slot's first candle read can 502 and the next one succeed. Failing the
# gate on the first try rolls back a good release, so the probe is retried and
# only a slot that never serves candles is rejected.
: > "$DEPLOY_TEST_STOCK_ATTEMPT_FILE"
if ! DEPLOY_TEST_CURL_MODE=stock_flaky DEPLOY_TEST_STOCK_FLAKY_FAILURES=2 \
  gate_app_container blue sha-abc123; then
  echo "Expected a slot whose first candle reads fail to still pass once they recover." >&2
  exit 1
fi

: > "$DEPLOY_TEST_STOCK_ATTEMPT_FILE"
if DEPLOY_TEST_CURL_MODE=stock_flaky DEPLOY_TEST_STOCK_FLAKY_FAILURES=999 \
  gate_app_container blue sha-abc123; then
  echo "Expected a slot that never serves candles to fail the gate." >&2
  exit 1
fi
: > "$DEPLOY_TEST_STOCK_ATTEMPT_FILE"

# --- scanner scan gate --------------------------------------------------------
# /api/ready's scanner dependency only asks the engine's /health, so a scan that
# has become too expensive to serve passes it. On 2026-09-14 the scanner-v8 algo
# bump shipped with a green deploy while /api/scanner answered 502 for half an
# hour. The gate now runs the real query behind a latency budget.

: > "$DEPLOY_TEST_LOG"
: > "$DEPLOY_TEST_SCANNER_ATTEMPT_FILE"
if ! gate_app_container blue sha-abc123; then
  echo "Expected a healthy slot to pass the scanner gate." >&2
  exit 1
fi
assert_log_contains "/api/scanner?assets=stocks&limit=20"

# The config is load-bearing: a budget at or above the app's own abort makes the
# slow verdict unreachable and the gate blind to the latency it exists to catch.
for scanner_config in \
  "SCANNER_PROBE_ATTEMPTS=0" \
  "SCANNER_PROBE_RETRY_DELAY_SECONDS=-1" \
  "SCANNER_PROBE_BUDGET_SECONDS=20" \
  "SCANNER_PROBE_BUDGET_SECONDS=abc" \
  "SCANNER_PROBE_CEILING_SECONDS=0"; do
  if ( export "$scanner_config"; validate_scanner_probe_config ) 2>/dev/null; then
    echo "Expected an invalid scanner probe setting ($scanner_config) to fail closed." >&2
    exit 1
  fi
done
validate_scanner_probe_config

# Everything that is not a served scan stops the candidate before cutover: a 502
# from the route, the engine's busy refusal in either form, the 202 the engine
# returns while it is still building a condition, an empty page, and a row the
# table could not render.
for scanner_failure in scanner_down scanner_busy scanner_busy_429 scanner_pending \
  scanner_pending_rows scanner_empty scanner_malformed; do
  : > "$DEPLOY_TEST_SCANNER_ATTEMPT_FILE"
  if ( SCANNER_PROBE_ATTEMPTS=1
    DEPLOY_TEST_CURL_MODE="$scanner_failure" gate_app_container blue sha-abc123
  ) 2>/dev/null; then
    echo "Expected an unserved scanner scan ($scanner_failure) to stop the candidate." >&2
    exit 1
  fi
done

# The same shape as the candle probe: a scan that errors on the first reads and
# then answers must not cost a good release its cutover.
: > "$DEPLOY_TEST_SCANNER_ATTEMPT_FILE"
if ! DEPLOY_TEST_CURL_MODE=scanner_flaky DEPLOY_TEST_SCANNER_FLAKY_FAILURES=2 \
  gate_app_container blue sha-abc123; then
  echo "Expected a slot whose first scans fail to still pass once they recover." >&2
  exit 1
fi

: > "$DEPLOY_TEST_SCANNER_ATTEMPT_FILE"
scanner_error_output="$(
  DEPLOY_TEST_CURL_MODE=scanner_flaky DEPLOY_TEST_SCANNER_FLAKY_FAILURES=999 \
    gate_app_container blue sha-abc123 2>&1 || true
)"
if [[ "$scanner_error_output" != *"scanner scans never succeeded"* ]]; then
  echo "Expected a slot that never serves scans to fail the gate as an error." >&2
  exit 1
fi

# An algo-version rebuild degrades scan latency without breaking the scan, and
# the ladder has to ride that out rather than refuse a working release.
: > "$DEPLOY_TEST_SCANNER_ATTEMPT_FILE"
if ! (
  SCANNER_PROBE_ATTEMPTS=3 SCANNER_PROBE_BUDGET_SECONDS=1 \
    DEPLOY_TEST_CURL_MODE=scanner_slow DEPLOY_TEST_SCANNER_SLOW_RESPONSES=1 \
    DEPLOY_TEST_SCANNER_SLOW_SECONDS=2 \
    gate_scanner_scan "http://127.0.0.1:3001"
); then
  echo "Expected a scan that is slow once and then prompt to pass the gate." >&2
  exit 1
fi

# When it never comes back under budget the release is still refused -- but as a
# latency verdict, not a dead engine, because the two have different fixes.
: > "$DEPLOY_TEST_SCANNER_ATTEMPT_FILE"
scanner_slow_output="$(
  SCANNER_PROBE_ATTEMPTS=2 SCANNER_PROBE_BUDGET_SECONDS=1 \
    DEPLOY_TEST_CURL_MODE=scanner_slow DEPLOY_TEST_SCANNER_SLOW_SECONDS=2 \
    gate_scanner_scan "http://127.0.0.1:3001" 2>&1 || true
)"
if [[ "$scanner_slow_output" != *"none finished inside the 1s budget"* ]]; then
  echo "Expected a permanently slow scanner to fail as a latency verdict." >&2
  exit 1
fi
if [[ "$scanner_slow_output" == *"never succeeded"* ]]; then
  echo "A slow-but-serving scanner was reported as an erroring one." >&2
  exit 1
fi

# The shape prod took on 2026-09-15 under the scanner-v9 rebuild: scans past the
# abort ceiling mixed with one that answered at 19s. A single errored attempt
# used to demote the whole run to "never succeeded", which tells the operator the
# scan path is broken and waiting will not help -- the opposite of the truth for
# a draining rebuild, and the reading that has to stay ruled out here.
: > "$DEPLOY_TEST_SCANNER_ATTEMPT_FILE"
scanner_brownout_output="$(
  SCANNER_PROBE_ATTEMPTS=3 SCANNER_PROBE_BUDGET_SECONDS=1 \
    DEPLOY_TEST_CURL_MODE=scanner_brownout DEPLOY_TEST_SCANNER_BROWNOUT_FAILURES=2 \
    DEPLOY_TEST_SCANNER_SLOW_SECONDS=2 \
    gate_scanner_scan "http://127.0.0.1:3001" 2>&1 || true
)"
if [[ "$scanner_brownout_output" == *"never succeeded"* ]]; then
  echo "An intermittently-serving scanner was reported as one that never answered." >&2
  exit 1
fi
if [[ "$scanner_brownout_output" != *"were intermittent in 3 attempts: 1 answered"* ]]; then
  echo "Expected an intermittent scanner to fail with its own verdict and counts." >&2
  exit 1
fi
if [[ "$scanner_brownout_output" != *"2 did not answer"* ]]; then
  echo "Expected the intermittent verdict to count the scans that never answered." >&2
  exit 1
fi

# The probe keeps what `curl -f` threw away: the status and the reason the app
# wrote. On 2026-10-02 the gate printed eighteen bare failures.
: > "$DEPLOY_TEST_SCANNER_ATTEMPT_FILE"
scanner_down_output="$(
  SCANNER_PROBE_ATTEMPTS=1 DEPLOY_TEST_CURL_MODE=scanner_down \
    gate_scanner_scan "http://127.0.0.1:3001" 2>&1 || true
)"
if [[ "$scanner_down_output" != *"HTTP 502"*"Scanner data is temporarily unavailable."* ]]; then
  echo "Expected a failed scan to report its status and the app's message." >&2
  exit 1
fi
if [[ "$scanner_down_output" == *"busy"* ]]; then
  echo "A scan that failed for another reason was reported as busy." >&2
  exit 1
fi

# A busy refusal is the engine having no free scan slot, which says nothing
# about the release's scan path, so it has its own verdict. The app reports it
# as a 502 carrying the engine's message; the engine itself says 429.
for scanner_busy_mode in scanner_busy scanner_busy_429; do
  : > "$DEPLOY_TEST_SCANNER_ATTEMPT_FILE"
  scanner_busy_output="$(
    SCANNER_PROBE_ATTEMPTS=2 DEPLOY_TEST_CURL_MODE="$scanner_busy_mode" \
      gate_scanner_scan "http://127.0.0.1:3001" 2>&1 || true
  )"
  if [[ "$scanner_busy_output" != *"refused all 2 scans as busy"* ]]; then
    echo "Expected an engine that refuses every scan as busy ($scanner_busy_mode) to say so." >&2
    exit 1
  fi
  if [[ "$scanner_busy_output" != *"2 of the 2 attempts were refused as busy"* ]]; then
    echo "Expected the busy verdict ($scanner_busy_mode) to count the refusals." >&2
    exit 1
  fi
  if [[ "$scanner_busy_output" != *"The scanner is busy. Try again shortly."* ]]; then
    echo "Expected each busy attempt ($scanner_busy_mode) to print the engine's message." >&2
    exit 1
  fi
  if [[ "$scanner_busy_output" == *"never succeeded"* ]]; then
    echo "An engine refusing scans as busy ($scanner_busy_mode) was reported as a broken scan path." >&2
    exit 1
  fi
done

# The 2026-10-02 shape: timeouts first, then busy refusals once the abandoned
# scans held every slot. The scan path never answered, and the busy part is
# still named rather than folded into the error count.
: > "$DEPLOY_TEST_SCANNER_ATTEMPT_FILE"
scanner_leak_output="$(
  SCANNER_PROBE_ATTEMPTS=4 DEPLOY_TEST_CURL_MODE=scanner_slot_leak \
    DEPLOY_TEST_SCANNER_LEAK_TIMEOUTS=2 \
    gate_scanner_scan "http://127.0.0.1:3001" 2>&1 || true
)"
if [[ "$scanner_leak_output" != *"never succeeded at http://127.0.0.1:3001 in 4 attempts"* ]]; then
  echo "Expected timeouts followed by busy refusals to fail as a scan that never succeeded." >&2
  exit 1
fi
if [[ "$scanner_leak_output" != *"2 of the 4 attempts were refused as busy"* ]]; then
  echo "Expected the verdict to count the busy refusals apart from the timeouts." >&2
  exit 1
fi
if [[ "$scanner_leak_output" != *"no answer inside the 20s abort ceiling"* ]]; then
  echo "Expected a timed-out scan to be reported as no answer inside the ceiling." >&2
  exit 1
fi

# The gate is skipped, not failed, where the scanner is not part of the release.
: > "$DEPLOY_TEST_LOG"
if ! ( unset SCANNER_URL; gate_app_container blue sha-abc123 ); then
  echo "Expected a release without SCANNER_URL to skip the scanner gate." >&2
  exit 1
fi
if grep -Fq "/api/scanner?" "$DEPLOY_TEST_LOG"; then
  echo "The scanner gate ran for a release with no scanner wired in." >&2
  exit 1
fi
: > "$DEPLOY_TEST_LOG"
if ! PROCHARTS_SCANNER_DEPLOY=off gate_app_container blue sha-abc123; then
  echo "Expected a disabled scanner deployment to skip the scanner gate." >&2
  exit 1
fi
if grep -Fq "/api/scanner?" "$DEPLOY_TEST_LOG"; then
  echo "The scanner gate ran with the scanner deployment turned off." >&2
  exit 1
fi
: > "$DEPLOY_TEST_SCANNER_ATTEMPT_FILE"

# --- unchanged-component reuse ------------------------------------------------
# The property every one of these protects: a recreate is skipped only when the
# release target is provably the code already running AND that code still passes
# its real behavior probe. Anything less takes the full deploy path.

head_tag="sha-$(git -C "$REPO_ROOT" rev-parse HEAD)"

: > "$DEPLOY_TEST_LOG"
market_data_reuse_output="$(
  IMAGE_TAG="$head_tag" DEPLOY_TEST_REUSE_MODE=match deploy_market_data_service
)"
if [[ "$market_data_reuse_output" != *"unchanged; reusing healthy services"* ]]; then
  echo "Expected an unchanged market-data stack to be reused." >&2
  exit 1
fi
if grep -Fq "up -d --no-build" "$DEPLOY_TEST_LOG"; then
  echo "An unchanged market-data stack was recreated anyway." >&2
  exit 1
fi
assert_log_contains "exec -T market-data node --input-type=module -e"

: > "$DEPLOY_TEST_LOG"
IMAGE_TAG="$head_tag" DEPLOY_TEST_REUSE_MODE=image_changed deploy_market_data_service
assert_log_count 1 "up -d --no-build --pull never --wait"

# Unchanged inputs are not enough on their own: a service that no longer answers
# its probe must still be recreated rather than silently reused.
: > "$DEPLOY_TEST_LOG"
market_data_unhealthy_output="$(
  IMAGE_TAG="$head_tag" DEPLOY_TEST_REUSE_MODE=match DEPLOY_TEST_DOCKER_MODE=python_down \
    deploy_market_data_service 2>&1 || true
)"
if [[ "$market_data_unhealthy_output" != *"behavior probe failed; recreating"* ]]; then
  echo "Expected a failing probe to override unchanged market-data inputs." >&2
  exit 1
fi
assert_log_contains "up -d --no-build --pull never --wait"

: > "$DEPLOY_TEST_LOG"
IMAGE_TAG="$head_tag" PROCHARTS_FORCE_DEPLOY=1 DEPLOY_TEST_REUSE_MODE=match deploy_market_data_service
assert_log_count 1 "up -d --no-build --pull never --wait"

# A lake that answers /health slower than the app slot will wait is not a lake to
# reuse. `/api/ready` gives each dependency READINESS_TIMEOUT_MS (3000) and calls
# it unreachable after that, so a probe here with no deadline of its own reused a
# lake the new slot then refused -- the 2026-09-15 rollback of 2b60af5e, where a
# release that touched none of this was rolled back for it. Both sides judge on
# the same budget now, and the recreate below is what a slow service gets.
: > "$DEPLOY_TEST_LOG"
market_data_slow_output="$(
  IMAGE_TAG="$head_tag" DEPLOY_TEST_REUSE_MODE=match DEPLOY_TEST_CURL_MODE=slow_shared_health \
    deploy_market_data_service 2>&1 || true
)"
if [[ "$market_data_slow_output" != *"behavior probe failed; recreating"* ]]; then
  echo "Expected a lake slower than the app's readiness budget to be recreated, not reused." >&2
  exit 1
fi
assert_log_contains "up -d --no-build --pull never --wait"
assert_log_contains "--max-time 3 http://127.0.0.1:8080/health"

# The budget is a knob, and raising it is how an operator says the slow answer is
# acceptable -- but then the app slot has to be given the same room, which is why
# it is one number on both sides rather than a hidden default here.
: > "$DEPLOY_TEST_LOG"
market_data_patient_output="$(
  IMAGE_TAG="$head_tag" DEPLOY_TEST_REUSE_MODE=match DEPLOY_TEST_CURL_MODE=slow_shared_health \
    SHARED_HEALTH_TIMEOUT_SECONDS=30 deploy_market_data_service 2>&1 || true
)"
if [[ "$market_data_patient_output" != *"unchanged; reusing healthy services"* ]]; then
  echo "Expected a raised shared-health budget to accept the slow lake." >&2
  exit 1
fi

# The scanner is reused on the same terms and must carry the same deadline.
: > "$DEPLOY_TEST_LOG"
scanner_slow_output="$(
  IMAGE_TAG="$head_tag" DEPLOY_TEST_REUSE_MODE=match DEPLOY_TEST_CURL_MODE=slow_shared_health \
    deploy_scanner_service 2>&1 || true
)"
if [[ "$scanner_slow_output" != *"health probe failed; recreating"* ]]; then
  echo "Expected a scanner slower than the app's readiness budget to be recreated, not reused." >&2
  exit 1
fi
assert_log_contains "--max-time 3 http://127.0.0.1:8090/health"

# Rollback shape: rollback-vm.sh re-enters this script with an older tag while
# the checkout stays on HEAD. That mismatch must refuse reuse, which is what
# makes a rollback recreate the components it is rolling back.
: > "$DEPLOY_TEST_LOG"
IMAGE_TAG="sha-0000000000000000000000000000000000000000" DEPLOY_TEST_REUSE_MODE=match \
  deploy_market_data_service
assert_log_count 1 "up -d --no-build --pull never --wait"

: > "$DEPLOY_TEST_LOG"
scanner_reuse_output="$(
  IMAGE_TAG="$head_tag" DEPLOY_TEST_REUSE_MODE=match deploy_scanner_service
)"
if [[ "$scanner_reuse_output" != *"unchanged; reusing healthy service"* ]]; then
  echo "Expected an unchanged scanner to be reused." >&2
  exit 1
fi
if grep -Fq "up -d --no-build" "$DEPLOY_TEST_LOG"; then
  echo "An unchanged scanner was recreated anyway." >&2
  exit 1
fi

: > "$DEPLOY_TEST_LOG"
IMAGE_TAG="$head_tag" DEPLOY_TEST_REUSE_MODE=image_changed deploy_scanner_service
assert_log_count 1 "up -d --no-build --pull never --wait"
# This probe succeeds, so every URL it asks for reaches the log. Readiness must ask /health and
# stop there: /coverage runs four aggregates over the snapshot and takes tens of seconds while a
# refresh queue drains, and because curl abandons the request at the health budget while the
# server keeps holding a pool connection, the retries starve each other until /health fails too.
# The data question has a better gate -- gate_scanner_scan runs a real scan pre-cutover.
assert_log_contains "8090/health"
assert_log_absent "8090/coverage"

: > "$DEPLOY_TEST_LOG"
IMAGE_TAG="sha-0000000000000000000000000000000000000000" DEPLOY_TEST_REUSE_MODE=match \
  deploy_scanner_service
assert_log_count 1 "up -d --no-build --pull never --wait"

# Data-quality readiness gates deploys, and unchanged images preserve the running worker.
: > "$DEPLOY_TEST_LOG"
data_quality_reuse_output="$(
  IMAGE_TAG="$head_tag" DEPLOY_TEST_REUSE_MODE=match deploy_data_quality_service
)"
[[ "$data_quality_reuse_output" == *"unchanged; reusing healthy service"* ]]
assert_log_count 0 "up -d --no-build"
assert_log_contains "--max-time 3 http://127.0.0.1:8095/health"

: > "$DEPLOY_TEST_LOG"
IMAGE_TAG="$head_tag" DEPLOY_TEST_REUSE_MODE=image_changed deploy_data_quality_service
assert_log_count 1 "up -d --no-build --pull never --wait"

: > "$DEPLOY_TEST_LOG"
IMAGE_TAG="sha-0000000000000000000000000000000000000000" DEPLOY_TEST_REUSE_MODE=match \
  deploy_data_quality_service
assert_log_count 1 "up -d --no-build --pull never --wait"

: > "$DEPLOY_TEST_LOG"
PROCHARTS_DATA_QUALITY_DEPLOY=off DEPLOY_TEST_DOCKER_MODE=version_fail deploy_data_quality_service
assert_log_count 0 "up -d --no-build"

: > "$DEPLOY_TEST_LOG"
if DATA_QUALITY_BUILD_ATTEMPTS=1 DEPLOY_TEST_DOCKER_MODE=pull_fail deploy_data_quality_service; then
  echo "Expected a failed quality image pull to prevent deployment." >&2
  exit 1
fi
assert_log_count 0 "up -d --no-build"
assert_log_contains "logs --tail=120 data-quality"

: > "$DEPLOY_TEST_LOG"
if DATA_QUALITY_HEALTH_ATTEMPTS=1 DEPLOY_TEST_CURL_MODE=data_quality_down deploy_data_quality_service; then
  echo "Expected an unhealthy quality worker to fail deployment readiness." >&2
  exit 1
fi
assert_log_count 1 "up -d --no-build --pull never --wait"
assert_log_contains "logs --tail=120 data-quality"

# --- blue-green release -------------------------------------------------------
# The property every one of these protects: traffic only ever moves after the
# new container proves itself, and every failure before that point leaves the
# running release serving.

# The harness sources deploy-vm.sh, so its PROCHARTS_* env overrides were already
# resolved into these script-level variables. Set those directly, as the
# market-data cases above do.
CADDYFILE="$TEST_ROOT/procharts.caddyfile"
export DEPLOY_TEST_ACTIVE_CADDYFILE="$CADDYFILE"
STATE_FILE="$TEST_ROOT/state/release"
DRAIN_SECONDS=0
APP_READY_ATTEMPTS=3
APP_READY_CONSECUTIVE=2
CUTOVER_HEALTH_ATTEMPTS=3
CUTOVER_HEALTH_CONSECUTIVE=2
IMAGE_TAG="sha-abc123"
export DEPLOY_TEST_REPORTED_SHA="abc123"

set_test_caddy_backend() {
  sed "s/__ACTIVE_PORT__/$1/g" "$CADDYFILE_TEMPLATE" > "$CADDYFILE"
  printf '%s\n' "$1" > "$DEPLOY_TEST_CADDY_STATE_FILE"
}

set_test_caddy_backend 3003

# Preflight repairs the exact production failure before migrations or service
# mutation: persisted/live backend ports agree, but the old site label returns
# an empty response for the Host cloudflared preserves.
: > "$DEPLOY_TEST_LOG"
sed -e 's|http://:3000 {|http://127.0.0.1:3000 {|' \
  -e '/^[[:space:]]*bind 127[.]0[.]0[.]1$/d' \
  -e 's/__ACTIVE_PORT__/3003/g' "$CADDYFILE_TEMPLATE" > "$CADDYFILE"
DEPLOY_TEST_CURL_MODE=host_matcher_empty preflight_release_target
assert_log_contains "caddy reload"
grep -Fq 'http://:3000 {' "$CADDYFILE"
grep -Fq 'bind 127.0.0.1' "$CADDYFILE"
! grep -Fq 'http://127.0.0.1:3000 {' "$CADDYFILE"
assert_log_count 0 "docker pull"
assert_log_count 0 "docker run"
assert_log_count 0 "docker rm"

# A same-backend candidate that reloads but fails its public probe restores the
# exact preflight file and aborts before migrations or service/container work.
: > "$DEPLOY_TEST_LOG"
set_test_caddy_backend 3003
sed -e 's|http://:3000 {|http://127.0.0.1:3000 {|' \
  -e '/^[[:space:]]*bind 127[.]0[.]0[.]1$/d' \
  -e 's/__ACTIVE_PORT__/3003/g' "$CADDYFILE_TEMPLATE" > "$CADDYFILE"
cp "$CADDYFILE" "$TEST_ROOT/preflight-refresh.before"
if DEPLOY_TEST_CURL_MODE=empty_public preflight_release_target; then
  echo "Expected a failed public-route refresh to abort preflight." >&2
  exit 1
fi
command cmp -s "$TEST_ROOT/preflight-refresh.before" "$CADDYFILE"
[[ "$(cat "$DEPLOY_TEST_CADDY_STATE_FILE")" == 3003 ]]
assert_log_count 2 "caddy reload"
assert_log_count 0 "docker pull"
assert_log_count 0 "docker run"
assert_log_count 0 "docker rm"
assert_log_count 0 "docker compose"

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

# If the public route is unreachable even after exact-config failback, keep the
# candidate alongside the legacy backend because traffic cannot be confirmed.
: > "$DEPLOY_TEST_LOG"
rm -f "$STATE_FILE"
set_test_caddy_backend 3003
export DEPLOY_TEST_PM2_NAME=procharts-demo
if DEPLOY_TEST_CURL_MODE=public_down DEPLOY_TEST_ACTIVE_SLOT=none deploy_app_blue_green; then
  echo "Expected a failed public Caddy check to fail the first release." >&2
  exit 1
fi
unset DEPLOY_TEST_PM2_NAME
assert_log_count 2 "caddy reload"
assert_log_count 1 "docker rm -f procharts-app-blue"
if grep -Fq "pm2 delete" "$DEPLOY_TEST_LOG"; then
  echo "The legacy pm2 fallback was removed before the public cutover passed." >&2
  exit 1
fi
if ! grep -Fq "reverse_proxy 127.0.0.1:3003" "$CADDYFILE"; then
  echo "Expected a failed first cutover to restore Caddy's legacy backend." >&2
  exit 1
fi
[[ ! -e "$STATE_FILE" ]]

# Regression for Caddy's old `http://127.0.0.1:3000` site label: the loopback
# Host looked healthy while the production Host returned an empty HTTP 200.
# The public-host gate must restore the exact known-good config, re-probe it,
# keep pm2, and remove only the candidate.
: > "$DEPLOY_TEST_LOG"
rm -f "$STATE_FILE"
set_test_caddy_backend 3003
GOOD_CADDYFILE_TEMPLATE="$CADDYFILE_TEMPLATE"
GOOD_CADDYFILE="$TEST_ROOT/caddy-good.before"
BAD_CADDYFILE_TEMPLATE="$TEST_ROOT/caddy-host-matcher.tmpl"
cp "$CADDYFILE" "$GOOD_CADDYFILE"
sed -e 's|http://:3000 {|http://127.0.0.1:3000 {|' \
  -e '/^[[:space:]]*bind 127[.]0[.]0[.]1$/d' \
  "$GOOD_CADDYFILE_TEMPLATE" > "$BAD_CADDYFILE_TEMPLATE"
sed 's/__ACTIVE_PORT__/3003/g' "$BAD_CADDYFILE_TEMPLATE" > "$CADDYFILE"
loopback_page="$(DEPLOY_TEST_CURL_MODE=host_matcher_empty curl -fsS "http://127.0.0.1:3000/")"
[[ -n "$loopback_page" ]]
public_page="$(DEPLOY_TEST_CURL_MODE=host_matcher_empty curl -fsS \
  --header 'Host: procharts.thefiscalwire.com' "http://127.0.0.1:3000/")"
[[ -z "$public_page" ]]
cp "$GOOD_CADDYFILE" "$CADDYFILE"
: > "$DEPLOY_TEST_LOG"
CADDYFILE_TEMPLATE="$BAD_CADDYFILE_TEMPLATE"
export DEPLOY_TEST_PM2_NAME=procharts-demo
if DEPLOY_TEST_CURL_MODE=host_matcher_empty DEPLOY_TEST_ACTIVE_SLOT=none deploy_app_blue_green; then
  echo "Expected an empty production-Host response to fail the first release." >&2
  exit 1
fi
unset DEPLOY_TEST_PM2_NAME
CADDYFILE_TEMPLATE="$GOOD_CADDYFILE_TEMPLATE"
assert_log_contains "--header Host: procharts.thefiscalwire.com"
assert_log_count 2 "caddy reload"
assert_log_count 2 "docker rm -f procharts-app-blue"
assert_log_count 0 "docker rm -f procharts-app-green"
if grep -Fq "pm2 delete" "$DEPLOY_TEST_LOG"; then
  echo "The legacy pm2 fallback was removed after an empty production-Host response." >&2
  exit 1
fi
[[ ! -e "$STATE_FILE" ]]
command cmp -s "$GOOD_CADDYFILE" "$CADDYFILE"
grep -Fq "reverse_proxy 127.0.0.1:3003" "$CADDYFILE"
[[ "$(cat "$DEPLOY_TEST_CADDY_STATE_FILE")" == 3003 ]]

# A 200 public path is insufficient: it must be the candidate SHA rather than a
# stale backend that still happens to serve healthy pages.
: > "$DEPLOY_TEST_LOG"
set_test_caddy_backend 3003
export DEPLOY_TEST_PM2_NAME=procharts-demo
if DEPLOY_TEST_CURL_MODE=public_wrong_sha DEPLOY_TEST_ACTIVE_SLOT=none deploy_app_blue_green; then
  echo "Expected a stale SHA through Caddy to fail the first release." >&2
  exit 1
fi
unset DEPLOY_TEST_PM2_NAME
assert_log_count 2 "caddy reload"
if grep -Fq "pm2 delete" "$DEPLOY_TEST_LOG"; then
  echo "The legacy pm2 fallback was removed before the public SHA matched." >&2
  exit 1
fi
grep -Fq "reverse_proxy 127.0.0.1:3003" "$CADDYFILE"

# First release: nothing is running, so blue is chosen and traffic moves to it.
: > "$DEPLOY_TEST_LOG"
rm -f "$STATE_FILE"
export DEPLOY_TEST_PM2_NAME=procharts-demo
DEPLOY_TEST_ACTIVE_SLOT=none deploy_app_blue_green
unset DEPLOY_TEST_PM2_NAME
assert_log_contains "pull ghcr.io/rabinovich101/procharting-app:sha-abc123"
assert_log_contains "--name procharts-app-blue"
assert_log_contains "--publish 127.0.0.1:3001:3000"
assert_log_contains "caddy adapt"
assert_log_contains "caddy reload"
assert_log_contains "pm2 delete procharts-demo"
assert_log_before "curl -fsS --max-time 10 --header Host: procharts.thefiscalwire.com http://127.0.0.1:3000/" "pm2 delete procharts-demo"
if ! grep -Fq "reverse_proxy 127.0.0.1:3001" "$CADDYFILE"; then
  echo "Expected the rendered Caddyfile to point at the blue slot port." >&2
  exit 1
fi
if ! grep -Fq 'http://:3000 {' "$CADDYFILE" ||
  ! grep -Fq 'bind 127.0.0.1' "$CADDYFILE"; then
  echo "Expected Caddy to accept the public Host only on its loopback listener." >&2
  exit 1
fi

# The app must reach its siblings by service name; 127.0.0.1 inside the
# container is the container itself and would break auth at run time.
assert_log_contains "MARKET_DATA_URL=http://market-data:8080"
# The whole env file is handed over, so nothing added to it later is silently
# dropped by the container boundary the way an --env allowlist would drop it.
assert_log_contains "--env-file"
assert_log_contains "SCANNER_URL=http://scanner:8090"
# PROCHARTS_SUPABASE_PROXY_TARGET must not be an explicit `--env` argument
# either: the image owns the value that matches its routes manifest.
if grep -Fq -- "PROCHARTS_SUPABASE_PROXY_TARGET" "$DEPLOY_TEST_LOG"; then
  echo "The deploy passed a build-time-only proxy target as an explicit run-time env." >&2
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

# Initial candidate/public checks pass, but shared lake pressure appears during
# the drain. Preserve the exact prior route, live slot, and committed release.
: > "$DEPLOY_TEST_LOG"
set_test_caddy_backend 3001
cp "$CADDYFILE" "$TEST_ROOT/late-failure.caddy.before"
cp "$STATE_FILE" "$TEST_ROOT/late-failure.state.before"
if (
  sleep() { printf 'drain-wait:%s\n' "$1" >> "$DEPLOY_TEST_LOG"; }
  DRAIN_SECONDS=90
  DEPLOY_TEST_CURL_MODE=late_stock_failure DEPLOY_TEST_ACTIVE_SLOT=blue \
    DEPLOY_TEST_ACTIVE_TAG=sha-a11d999 deploy_app_blue_green
); then
  echo "Expected late stock failure to reject the release before retiring its fallback." >&2
  exit 1
fi
assert_log_contains "drain-wait:90"
assert_log_before "http://127.0.0.1:3000/api/stocks?symbol=MNST" "drain-wait:90"
assert_log_count 0 "docker rm -f procharts-app-blue"
assert_log_count 0 "docker images"
assert_log_count 2 "caddy reload"
command cmp -s "$TEST_ROOT/late-failure.caddy.before" "$CADDYFILE"
command cmp -s "$TEST_ROOT/late-failure.state.before" "$STATE_FILE"
[[ "$(cat "$DEPLOY_TEST_CADDY_STATE_FILE")" == 3001 ]]

# If a drain was interrupted after a green cutover, both containers remain. The
# persisted Caddy backend is the live one, so blue is safely replaced next.
: > "$DEPLOY_TEST_LOG"
set_test_caddy_backend 3002
DEPLOY_TEST_RUNNING_SLOTS=blue,green DEPLOY_TEST_GREEN_TAG="sha-green999" deploy_app_blue_green
assert_log_contains "--name procharts-app-blue"
assert_log_contains "docker rm -f procharts-app-blue"
assert_log_contains "docker rm -f procharts-app-green"
if ! grep -Fq "PREVIOUS_TAG=sha-green999" "$STATE_FILE"; then
  echo "Expected Caddy's green backend, not lexical blue, to be recorded as displaced." >&2
  exit 1
fi

# A crash between persisting and reloading can temporarily desynchronise Caddy's
# file and live admin config. Treat that as ambiguous and preserve both slots.
: > "$DEPLOY_TEST_LOG"
set_test_caddy_backend 3002
sed "s/__ACTIVE_PORT__/3001/g" "$CADDYFILE_TEMPLATE" > "$CADDYFILE"
if DEPLOY_TEST_RUNNING_SLOTS=blue,green deploy_app_blue_green; then
  echo "Expected mismatched persisted/running Caddy backends to abort the release." >&2
  exit 1
fi
assert_log_count 0 "docker rm -f"
assert_log_count 0 "docker run"

# If Caddy points outside the release slots while containers exist, no target is
# provably idle. Abort without pulling, removing, or starting anything.
: > "$DEPLOY_TEST_LOG"
set_test_caddy_backend 3003
if DEPLOY_TEST_RUNNING_SLOTS=blue,green deploy_app_blue_green; then
  echo "Expected an ambiguous Caddy/container state to abort the release." >&2
  exit 1
fi
assert_log_count 0 "docker pull"
assert_log_count 0 "docker rm -f"
assert_log_count 0 "docker run"

# A failed pull must abort before anything live is touched.
: > "$DEPLOY_TEST_LOG"
set_test_caddy_backend 3001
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

# Candidate syntax validation happens before the persistent config changes.
: > "$DEPLOY_TEST_LOG"
if DEPLOY_TEST_CADDY_MODE=adapt_fail DEPLOY_TEST_ACTIVE_SLOT=blue deploy_app_blue_green; then
  echo "Expected an invalid Caddy candidate to fail the release." >&2
  exit 1
fi
assert_log_count 0 "caddy reload"
assert_log_count 2 "docker rm -f procharts-app-green"
if ! grep -Fq "reverse_proxy 127.0.0.1:3001" "$CADDYFILE"; then
  echo "Caddy validation failure changed the persistent backend." >&2
  exit 1
fi

# If the new reload fails but the old config reloads, the disk config is restored
# and the failed target is safe to remove.
: > "$DEPLOY_TEST_LOG"
if DEPLOY_TEST_CADDY_MODE=reload_once_fail DEPLOY_TEST_ACTIVE_SLOT=blue deploy_app_blue_green; then
  echo "Expected a failed initial Caddy reload to fail the release." >&2
  exit 1
fi
assert_log_count 2 "caddy reload"
assert_log_count 2 "docker rm -f procharts-app-green"
if ! grep -Fq "reverse_proxy 127.0.0.1:3001" "$CADDYFILE"; then
  echo "A recovered Caddy reload did not restore the persistent backend." >&2
  exit 1
fi

# If neither the cutover nor failback reload can be confirmed, keep both
# containers. Deleting either one could delete Caddy's actual live backend.
: > "$DEPLOY_TEST_LOG"
if DEPLOY_TEST_CADDY_MODE=reload_fail DEPLOY_TEST_ACTIVE_SLOT=blue deploy_app_blue_green; then
  echo "Expected a failed Caddy reload to fail the release." >&2
  exit 1
fi
if grep -Fq "docker rm -f procharts-app-blue" "$DEPLOY_TEST_LOG"; then
  echo "A failed cutover stopped the still-live previous slot." >&2
  exit 1
fi
assert_log_count 1 "docker rm -f procharts-app-green"
if ! grep -Fq "reverse_proxy 127.0.0.1:3001" "$CADDYFILE"; then
  echo "An ambiguous reload left the persistent config on the failed target." >&2
  exit 1
fi

# An admin-set loopback URL is still rewritten, because loopback cannot work
# from inside the container regardless of who chose it. The URL is set before
# the call, as deploy-vm.sh sets it, not as `MARKET_DATA_URL=... fn`: bash 5.2
# exports a function's change to a prefix variable back to the caller, and
# GitHub's ubuntu-26.04 bash does not.
MARKET_DATA_URL="http://127.0.0.1:8080"
ensure_market_data_url_env
if [[ "$MARKET_DATA_URL" != "http://market-data:8080" ]]; then
  echo "Expected a loopback MARKET_DATA_URL to be rewritten for the container network." >&2
  exit 1
fi
# A deliberate non-loopback host is a real choice and must be preserved.
MARKET_DATA_URL="http://lake.internal:8080"
ensure_market_data_url_env
if [[ "$MARKET_DATA_URL" != "http://lake.internal:8080" ]]; then
  echo "Expected a non-loopback MARKET_DATA_URL to be preserved." >&2
  exit 1
fi

# --- Redis ----------------------------------------------------------------
# The deploy runs Redis as a Compose service on the Supabase network, so the app gets its service
# name by default and a loopback value is rewritten to it. Another host is an administrator's own
# Redis. With the Redis deploy off or impossible, an unset URL must stay unset: pointing the app
# at a Redis nobody started would make its admission fail closed.
expect_redis_url() {
  local description="$1" expected="$2" actual
  actual="$(ensure_redis_url_env && printf '%s' "${REDIS_URL:-}")"
  if [[ "$actual" != "$expected" ]]; then
    echo "Expected $description to give REDIS_URL='$expected', got '$actual'." >&2
    exit 1
  fi
}
(
  unset REDIS_URL PROCHARTS_REDIS_DEPLOY
  expect_redis_url "an unset URL" "redis://redis:6379"
  REDIS_URL="redis://127.0.0.1:6379" expect_redis_url "a loopback URL" "redis://redis:6379"
  REDIS_URL="redis://localhost:6379/0" expect_redis_url "a localhost URL" "redis://redis:6379"
  REDIS_URL="redis://cache.internal:6379" expect_redis_url "another host" "redis://cache.internal:6379"
)
(
  unset REDIS_URL
  export PROCHARTS_REDIS_DEPLOY=off
  expect_redis_url "an unset URL with the Redis deploy off" ""
  REDIS_URL="redis://127.0.0.1:6379" expect_redis_url "a loopback URL with the Redis deploy off" \
    "redis://host.docker.internal:6379"
)
(
  unset REDIS_URL PROCHARTS_REDIS_DEPLOY
  export PROCHARTING_SUPABASE_RUNTIME_DIR="$TEST_ROOT/missing-runtime"
  expect_redis_url "an unset URL without a Supabase runtime" ""
)

# Started with `up` and never force-recreated, so an unchanged Redis keeps its state.
: > "$DEPLOY_TEST_LOG"
deploy_redis_service >/dev/null
assert_log_contains "docker compose -f $REPO_ROOT/infra/redis/docker-compose.yml up -d --pull missing --wait --wait-timeout 60"
assert_log_count 0 "--force-recreate"

: > "$DEPLOY_TEST_LOG"
PROCHARTS_REDIS_DEPLOY=off deploy_redis_service >/dev/null
assert_log_count 0 "infra/redis"

# First deploy: nothing uses Redis yet, so a failed start leaves the live release unchanged.
: > "$DEPLOY_TEST_LOG"
if redis_output="$(DEPLOY_TEST_REDIS_MODE=up_fail deploy_redis_service 2>&1)"; then
  echo "Expected a Redis that does not become healthy to fail its deploy step." >&2
  exit 1
fi
assert_log_contains "infra/redis/docker-compose.yml logs --tail=120 redis"
if [[ "$redis_output" != *"does not use it yet and is unchanged"* ]]; then
  echo "A first Redis start that failed must say the live release is unchanged." >&2
  exit 1
fi

# A running Redis with the same definition is left alone, without a warning.
redis_output="$(DEPLOY_TEST_REUSE_MODE=match deploy_redis_service 2>&1)"
if [[ "$redis_output" == *WARNING* ]]; then
  echo "An unchanged running Redis must not be reported as recreated." >&2
  exit 1
fi

# A changed definition is recreated under a live slot that already uses Redis: say so, and if the
# new Redis never answers, say that the live slot is failing closed rather than unchanged.
redis_output="$(DEPLOY_TEST_REUSE_MODE=match DEPLOY_TEST_REDIS_MODE=changed deploy_redis_service 2>&1)"
if [[ "$redis_output" != *"WARNING: the Redis definition changed"* ]]; then
  echo "A changed Redis definition must warn that its state resets under the live slot." >&2
  exit 1
fi
if redis_output="$(DEPLOY_TEST_REUSE_MODE=match DEPLOY_TEST_REDIS_MODE=changed_up_fail deploy_redis_service 2>&1)"; then
  echo "Expected a recreated Redis that does not become healthy to fail its deploy step." >&2
  exit 1
fi
if [[ "$redis_output" != *"failing closed now"* || "$redis_output" == *"is unchanged"* ]]; then
  echo "A failed Redis recreate under a live slot must say the live slot is failing closed." >&2
  exit 1
fi


# main must prove the Caddy source of truth before migrations or either service
# can mutate production. This closes the setup/deploy overlap window.
: > "$DEPLOY_TEST_LOG"
if ! (
  ENV_FILE="$TEST_ROOT/missing-app-env"
  configure_caddy_public_host() { :; }
  ensure_market_data_url_env() { :; }
  ensure_scanner_url_env() { :; }
  ensure_redis_url_env() { :; }
  configure_backtester_client_ip_header() { :; }
  active_slot() { echo blue; }
  current_app_tag() { echo sha-a11d999; }
  preflight_release_target() {
    printf 'preflight-release-target\n' >> "$DEPLOY_TEST_LOG"
  }
  validate_runtime_supabase_config() {
    printf 'validate-runtime-supabase-config\n' >> "$DEPLOY_TEST_LOG"
  }
  deploy_redis_service() {
    printf 'deploy-redis-service\n' >> "$DEPLOY_TEST_LOG"
  }
  run_supabase_migrations() {
    printf 'run-supabase-migrations:%s\n' "${1:-all}" >> "$DEPLOY_TEST_LOG"
  }
  market_data_deploy_disabled() { return 1; }
  deploy_market_data_service() {
    printf 'deploy-market-data-service\n' >> "$DEPLOY_TEST_LOG"
  }
  deploy_scanner_service() {
    printf 'deploy-scanner-service\n' >> "$DEPLOY_TEST_LOG"
  }
  deploy_data_quality_service() {
    printf 'deploy-data-quality-service\n' >> "$DEPLOY_TEST_LOG"
  }
  deploy_app_blue_green() {
    printf 'deploy-app-blue-green\n' >> "$DEPLOY_TEST_LOG"
  }
  probe_deployed_app() {
    printf 'probe-deployed-app\n' >> "$DEPLOY_TEST_LOG"
  }
  main
); then
  echo "Expected the fully stubbed deployment sequence to succeed." >&2
  exit 1
fi
assert_log_before "preflight-release-target" "validate-runtime-supabase-config"
assert_log_before "validate-runtime-supabase-config" "deploy-redis-service"
assert_log_before "deploy-redis-service" "run-supabase-migrations:pre-market-data"
assert_log_before "validate-runtime-supabase-config" "run-supabase-migrations:pre-market-data"
assert_log_before "run-supabase-migrations:pre-market-data" "deploy-market-data-service"
assert_log_before "deploy-market-data-service" "run-supabase-migrations:post-market-data"
assert_log_before "run-supabase-migrations:post-market-data" "deploy-scanner-service"
assert_log_before "deploy-scanner-service" "deploy-data-quality-service"
assert_log_before "deploy-data-quality-service" "deploy-app-blue-green"
assert_log_count 0 "probe-deployed-app"

# A Redis that will not start stops the release before migrations or any other service moves.
# Nothing else changed, so the recovery trap is not armed yet.
: > "$DEPLOY_TEST_LOG"
if (
  ENV_FILE="$TEST_ROOT/missing-app-env"
  export DEPLOY_TEST_REDIS_MODE=up_fail
  configure_caddy_public_host() { :; }
  configure_backtester_client_ip_header() { :; }
  active_slot() { echo blue; }
  current_app_tag() { echo sha-a11d999; }
  preflight_release_target() { :; }
  validate_runtime_supabase_config() { :; }
  run_supabase_migrations() {
    printf 'run-supabase-migrations:%s\n' "${1:-all}" >> "$DEPLOY_TEST_LOG"
  }
  deploy_market_data_service() {
    printf 'deploy-market-data-service\n' >> "$DEPLOY_TEST_LOG"
  }
  deploy_app_blue_green() {
    printf 'deploy-app-blue-green\n' >> "$DEPLOY_TEST_LOG"
  }
  recover_failed_deployment() {
    printf 'recover-failed-deployment\n' >> "$DEPLOY_TEST_LOG"
  }
  main
) >/dev/null 2>&1; then
  echo "Expected a Redis that will not start to abort main." >&2
  exit 1
fi
assert_log_contains "infra/redis/docker-compose.yml up -d --pull missing --wait"
for forbidden in run-supabase-migrations deploy-market-data-service deploy-app-blue-green recover-failed-deployment "docker run"; do
  if grep -Fq -- "$forbidden" "$DEPLOY_TEST_LOG"; then
    echo "A failed Redis start still ran $forbidden." >&2
    exit 1
  fi
done

# A failed post-service repair must stop before scanner/app rollout even when
# main is invoked from a conditional context that suppresses Bash errexit.
: > "$DEPLOY_TEST_LOG"
if (
  ENV_FILE="$TEST_ROOT/missing-app-env"
  configure_caddy_public_host() { :; }
  ensure_market_data_url_env() { :; }
  ensure_scanner_url_env() { :; }
  ensure_redis_url_env() { :; }
  configure_backtester_client_ip_header() { :; }
  active_slot() { echo blue; }
  current_app_tag() { echo sha-a11d999; }
  preflight_release_target() { :; }
  validate_runtime_supabase_config() { :; }
  deploy_redis_service() { :; }
  run_supabase_migrations() {
    printf 'run-supabase-migrations:%s\n' "${1:-all}" >> "$DEPLOY_TEST_LOG"
    [[ "${1:-all}" != post-market-data ]]
  }
  market_data_deploy_disabled() { return 1; }
  deploy_market_data_service() {
    printf 'deploy-market-data-service\n' >> "$DEPLOY_TEST_LOG"
  }
  deploy_scanner_service() {
    printf 'deploy-scanner-service\n' >> "$DEPLOY_TEST_LOG"
  }
  deploy_data_quality_service() {
    printf 'deploy-data-quality-service\n' >> "$DEPLOY_TEST_LOG"
  }
  deploy_app_blue_green() {
    printf 'deploy-app-blue-green\n' >> "$DEPLOY_TEST_LOG"
  }
  probe_deployed_app() {
    printf 'probe-deployed-app\n' >> "$DEPLOY_TEST_LOG"
  }
  main
); then
  echo "Expected a failed post-market-data migration to abort main." >&2
  exit 1
fi
assert_log_before "deploy-market-data-service" "run-supabase-migrations:post-market-data"
for forbidden in deploy-scanner-service deploy-data-quality-service deploy-app-blue-green probe-deployed-app; do
  if grep -Fq "$forbidden" "$DEPLOY_TEST_LOG"; then
    echo "A failed post-market-data migration still ran $forbidden." >&2
    exit 1
  fi
done

: > "$DEPLOY_TEST_LOG"
if (
  preflight_release_target() {
    printf 'preflight-release-target\n' >> "$DEPLOY_TEST_LOG"
    return 1
  }
  deploy_redis_service() {
    printf 'deploy-redis-service\n' >> "$DEPLOY_TEST_LOG"
  }
  run_supabase_migrations() {
    printf 'run-supabase-migrations\n' >> "$DEPLOY_TEST_LOG"
  }
  deploy_market_data_service() {
    printf 'deploy-market-data-service\n' >> "$DEPLOY_TEST_LOG"
  }
  deploy_scanner_service() {
    printf 'deploy-scanner-service\n' >> "$DEPLOY_TEST_LOG"
  }
  deploy_data_quality_service() {
    printf 'deploy-data-quality-service\n' >> "$DEPLOY_TEST_LOG"
  }
  deploy_app_blue_green() {
    printf 'deploy-app-blue-green\n' >> "$DEPLOY_TEST_LOG"
  }
  main
); then
  echo "Expected a failed Caddy preflight to abort main." >&2
  exit 1
fi
assert_log_contains "preflight-release-target"
for forbidden in deploy-redis-service run-supabase-migrations deploy-market-data-service deploy-scanner-service deploy-data-quality-service deploy-app-blue-green; do
  if grep -Fq "$forbidden" "$DEPLOY_TEST_LOG"; then
    echo "Caddy preflight failure still ran $forbidden." >&2
    exit 1
  fi
done

# Runtime auth config is the next fail-fast boundary. It is checked only after
# Caddy state is proven, but still before migrations or service images move.
: > "$DEPLOY_TEST_LOG"
if (
  preflight_release_target() {
    printf 'preflight-release-target\n' >> "$DEPLOY_TEST_LOG"
  }
  validate_runtime_supabase_config() {
    printf 'validate-runtime-supabase-config\n' >> "$DEPLOY_TEST_LOG"
    return 1
  }
  deploy_redis_service() {
    printf 'deploy-redis-service\n' >> "$DEPLOY_TEST_LOG"
  }
  run_supabase_migrations() {
    printf 'run-supabase-migrations\n' >> "$DEPLOY_TEST_LOG"
  }
  deploy_market_data_service() {
    printf 'deploy-market-data-service\n' >> "$DEPLOY_TEST_LOG"
  }
  deploy_scanner_service() {
    printf 'deploy-scanner-service\n' >> "$DEPLOY_TEST_LOG"
  }
  deploy_data_quality_service() {
    printf 'deploy-data-quality-service\n' >> "$DEPLOY_TEST_LOG"
  }
  deploy_app_blue_green() {
    printf 'deploy-app-blue-green\n' >> "$DEPLOY_TEST_LOG"
  }
  main
); then
  echo "Expected missing Supabase runtime config to abort main." >&2
  exit 1
fi
assert_log_before "preflight-release-target" "validate-runtime-supabase-config"
for forbidden in deploy-redis-service run-supabase-migrations deploy-market-data-service deploy-scanner-service deploy-data-quality-service deploy-app-blue-green; do
  if grep -Fq "$forbidden" "$DEPLOY_TEST_LOG"; then
    echo "Supabase runtime config failure still ran $forbidden." >&2
    exit 1
  fi
done

# Run the real main -> rollback-vm.sh -> main path against only transport stubs.
# The app env deliberately tries to re-enable migrations and disable recreation:
# a recovery child must override those settings after loading it.
cat > "$TEST_ROOT/recovery-app.env" <<'ENV'
SUPABASE_PUBLIC_URL=https://supabase.example.test
SUPABASE_PUBLISHABLE_KEY=test-publishable-key
PROCHARTS_SUPABASE_MIGRATIONS=true
PROCHARTS_FORCE_DEPLOY=0
PROCHARTS_RECOVERY_IN_PROGRESS=0
ENV
run_recovery_deployment() (
  export PROCHARTS_ENV_FILE="$TEST_ROOT/recovery-app.env"
  export PROCHARTS_CADDYFILE="$CADDYFILE"
  export PROCHARTS_CADDYFILE_TEMPLATE="$CADDYFILE_TEMPLATE"
  export PROCHARTS_STATE_FILE="$STATE_FILE"
  export PROCHARTS_IMAGE_TAG=sha-abc123
  export PROCHARTS_DRAIN_SECONDS=0
  export PROCHARTS_APP_READY_ATTEMPTS=1
  export PROCHARTS_APP_READY_CONSECUTIVE=1
  export PROCHARTS_CUTOVER_HEALTH_ATTEMPTS=3
  export PROCHARTS_CUTOVER_HEALTH_CONSECUTIVE=2
  export PROCHARTS_SCANNER_BUILD_RETRY_DELAY_SECONDS=0
  export PROCHARTS_SCANNER_HEALTH_ATTEMPTS=1
  export PROCHARTS_DATA_QUALITY_BUILD_RETRY_DELAY_SECONDS=0
  export PROCHARTS_DATA_QUALITY_HEALTH_ATTEMPTS=1
  export PROCHARTS_DATA_QUALITY_BUILD_ATTEMPTS=1
  export DEPLOY_TEST_ACTIVE_SLOT=blue
  export DEPLOY_TEST_ACTIVE_TAG=sha-a11d999
  export DEPLOY_TEST_RUNNING_TAG_FILE="$TEST_ROOT/running-app-tag"
  printf '%s\n' "$DEPLOY_TEST_ACTIVE_TAG" > "$DEPLOY_TEST_RUNNING_TAG_FILE"
  command bash "$REPO_ROOT/scripts/deploy-vm.sh"
)

for recovery_failure in late_stock before_app post_migration interrupted all_services; do
  : > "$DEPLOY_TEST_LOG"
  set_test_caddy_backend 3001
  write_release_state sha-a11d999 sha-b22d888
  if DEPLOY_TEST_RECOVERY_FAILURE="$recovery_failure" \
    DEPLOY_TEST_CURL_MODE="$([[ "$recovery_failure" == late_stock ]] && echo late_stock_failure || echo healthy)" \
    run_recovery_deployment > "$TEST_ROOT/recovery-$recovery_failure.log" 2>&1; then
    echo "Expected $recovery_failure to leave the original deployment failed." >&2
    exit 1
  else
    recovery_status=$?
  fi
  if [[ "$recovery_failure" == interrupted ]]; then
    [[ "$recovery_status" == 143 ]]
  fi
  recovery_output="$(cat "$TEST_ROOT/recovery-$recovery_failure.log")"
  [[ "$recovery_output" == *"restoring the prior release sha-a11d999"* ]]
  [[ "$recovery_output" == *"Skipping Supabase migrations because PROCHARTS_SUPABASE_MIGRATIONS=false"* ]]
  assert_log_contains "shared-images:ghcr.io/rabinovich101/procharting-market-data:sha-a11d999|ghcr.io/rabinovich101/procharting-python-runner:sha-a11d999|"
  assert_log_count 1 "shared-images:ghcr.io/rabinovich101/procharting-market-data:sha-a11d999|"
  if [[ "$recovery_failure" == all_services ]]; then
    [[ "$recovery_output" == *"No further automatic rollback will run"* ]]
    assert_log_count 0 "docker run --detach"
    assert_log_count 0 "docker rm -f procharts-app-blue"
    [[ "$(cat "$DEPLOY_TEST_CADDY_STATE_FILE")" == 3001 ]]
  else
    [[ "$recovery_output" == *"Restored the prior app and shared services from sha-a11d999"* ]]
    assert_log_contains "shared-images:||ghcr.io/rabinovich101/procharting-scanner:sha-a11d999"
    if grep -Fq "shared-images:|||ghcr.io/rabinovich101/procharting-data-quality:sha-abc123" "$DEPLOY_TEST_LOG"; then
      assert_log_contains "stop data-quality"
      if grep -Fq "shared-images:|||ghcr.io/rabinovich101/procharting-data-quality:sha-a11d999" "$DEPLOY_TEST_LOG"; then
        echo "Recovery tried to restore a worker absent before the release." >&2
        exit 1
      fi
    fi
    assert_log_contains "--label procharts.release.tag=sha-a11d999"
    assert_log_before "shared-images:||ghcr.io/rabinovich101/procharting-scanner:sha-a11d999" "docker rm -f procharts-app-blue"
    grep -Fq 'ACTIVE_TAG=sha-a11d999' "$STATE_FILE"
  fi
done

# A missing/invalid label on a live slot must stop before replacing shared
# services; the persisted state file cannot substitute for the actual app tag.
for invalid_tag in '' '<no value>' sha-not-a-commit; do
  : > "$DEPLOY_TEST_LOG"
  if (
    ENV_FILE="$TEST_ROOT/missing-app-env"
    configure_caddy_public_host() { :; }
    ensure_market_data_url_env() { :; }
    ensure_scanner_url_env() { :; }
    ensure_redis_url_env() { :; }
    configure_backtester_client_ip_header() { :; }
    preflight_release_target() { :; }
    validate_runtime_supabase_config() { :; }
    run_supabase_migrations() { echo migration-mutation >> "$DEPLOY_TEST_LOG"; }
    active_slot() { echo blue; }
    current_app_tag() { echo "$invalid_tag"; }
    deploy_market_data_service() { echo shared-mutation >> "$DEPLOY_TEST_LOG"; }
    main
  ); then
    echo "Expected invalid live app tag '$invalid_tag' to reject shared-service changes." >&2
    exit 1
  fi
  assert_log_count 0 shared-mutation
  assert_log_count 0 migration-mutation
done

for invalid_consecutive in 0 -1 invalid 4; do
  : > "$DEPLOY_TEST_LOG"
  if (
    ENV_FILE="$TEST_ROOT/missing-app-env"
    CUTOVER_HEALTH_ATTEMPTS=3
    CUTOVER_HEALTH_CONSECUTIVE="$invalid_consecutive"
    configure_caddy_public_host() { :; }
    ensure_market_data_url_env() { echo configuration-mutation >> "$DEPLOY_TEST_LOG"; }
    main
  ); then
    echo "Expected invalid consecutive probe count '$invalid_consecutive' to reject the release." >&2
    exit 1
  fi
  assert_log_count 0 configuration-mutation
  assert_log_count 0 "docker compose"
  assert_log_count 0 "docker run"
done

# --- settle_shared_services ---------------------------------------------
# Recreating scanner and data-quality puts their boot work on the database the
# lake reads, so a lake that answered when it was deployed can be outside the
# app's readiness budget by the time the gate reads through it. This waits for
# that to pass, and must never fail a deployment on its own.

settle_probe_state="$TEST_ROOT/settle-probe"

settle_case() {
  # $1 = number of leading failed probes, $2 = extra env assignments
  printf '0' > "$settle_probe_state"
  local failures="$1"
  (
    sleep() { :; }
    scanner_deploy_disabled() { return 0; }
    curl() {
      local seen
      seen="$(cat "$settle_probe_state")"
      printf '%s' "$((seen + 1))" > "$settle_probe_state"
      ((seen < failures)) && return 1
      return 0
    }
    MARKET_DATA_PORT=8080
    SHARED_SETTLE_RETRY_DELAY_SECONDS=0
    settle_shared_services
  )
}

# A quiet lake is not delayed and says nothing.
settle_output="$(settle_case 0 2>&1)"
[[ -z "$settle_output" ]] || {
  echo "Expected a settled lake to print nothing, got: $settle_output" >&2
  exit 1
}
[[ "$(cat "$settle_probe_state")" == "$SHARED_SETTLE_CONSECUTIVE" ]] || {
  echo "Expected exactly $SHARED_SETTLE_CONSECUTIVE probes when already settled, got $(cat "$settle_probe_state")." >&2
  exit 1
}

# A lake busy for a while settles and reports that it did.
settle_output="$(settle_case 4 2>&1)"
[[ "$settle_output" == *"Shared services settled after"* ]] || {
  echo "Expected a recovering lake to report settling, got: $settle_output" >&2
  exit 1
}

# A lake that never settles warns, names the contention, and still returns 0 so
# the app gate stays the authority on whether the slot may take traffic.
settle_rc=0
settle_output="$(settle_case 10000 2>&1)" || settle_rc=$?
[[ "$settle_rc" == 0 ]] || {
  echo "settle_shared_services must never fail the deployment; exited $settle_rc." >&2
  exit 1
}
[[ "$settle_output" == *"WARNING: shared services never answered"* ]] || {
  echo "Expected an unsettled lake to warn, got: $settle_output" >&2
  exit 1
}
[[ "$settle_output" == *"rather than for the release"* ]] || {
  echo "Expected the warning to say the app gate may fail for contention, got: $settle_output" >&2
  exit 1
}

# One lucky answer between bursts is not proof: the streak must restart.
printf '0' > "$settle_probe_state"
settle_flaky_output="$(
  sleep() { :; }
  scanner_deploy_disabled() { return 0; }
  # Fails on every probe except the 2nd, so no run of SHARED_SETTLE_CONSECUTIVE exists.
  curl() {
    local seen
    seen="$(cat "$settle_probe_state")"
    printf '%s' "$((seen + 1))" > "$settle_probe_state"
    ((seen == 1)) && return 0
    return 1
  }
  MARKET_DATA_PORT=8080
  SHARED_SETTLE_RETRY_DELAY_SECONDS=0
  settle_shared_services 2>&1
)"
[[ "$settle_flaky_output" == *"WARNING: shared services never answered"* ]] || {
  echo "Expected an isolated healthy answer not to count as settled, got: $settle_flaky_output" >&2
  exit 1
}

# The scanner is judged on the same budget, so a busy scanner also holds the gate.
printf '0' > "$settle_probe_state"
settle_scanner_output="$(
  sleep() { :; }
  scanner_deploy_disabled() { return 1; }
  probe_scanner_service() { return 1; }
  curl() { return 0; }
  MARKET_DATA_PORT=8080
  SHARED_SETTLE_RETRY_DELAY_SECONDS=0
  settle_shared_services 2>&1
)"
[[ "$settle_scanner_output" == *"WARNING: shared services never answered"* ]] || {
  echo "Expected a busy scanner to hold the gate, got: $settle_scanner_output" >&2
  exit 1
}

# With both engines skipped there is nothing to wait for.
settle_skipped_output="$(
  sleep() { :; }
  scanner_deploy_disabled() { return 0; }
  curl() { return 1; }
  PROCHARTS_MARKET_DATA_DEPLOY=skip
  SHARED_SETTLE_ATTEMPTS=1
  SHARED_SETTLE_RETRY_DELAY_SECONDS=0
  settle_shared_services 2>&1
)"
[[ -z "$settle_skipped_output" ]] || {
  echo "Expected nothing to wait for when both engines are skipped, got: $settle_skipped_output" >&2
  exit 1
}

# The runtime file remains operator-owned while both private services receive
# the same effective credential through Compose's exported environment.
for token_case in derived explicit padded missing; do
  token_env="$TEST_ROOT/observability-${token_case}.env"
  token_capture="$TEST_ROOT/observability-${token_case}.captured"
  case "$token_case" in
    derived)
      printf '%s\n' "PROCHARTS_ADMIN_PASSWORD=' fixture-admin-password '" > "$token_env"
      expected_token="$(python3 - <<'PYTOKEN'
import hashlib
print(hashlib.sha256(b'procharts-observability:fixture-admin-password').hexdigest())
PYTOKEN
)"
      ;;
    explicit)
      printf '%s\n' "PROCHARTS_ADMIN_PASSWORD=fixture-admin-password" \
        "OBSERVABILITY_TOKEN=fixture-explicit-observability-token-1234567890" > "$token_env"
      expected_token=fixture-explicit-observability-token-1234567890
      ;;
    padded)
      printf '%s\n' "OBSERVABILITY_TOKEN='  fixture-explicit-observability-token-1234567890  '" > "$token_env"
      expected_token=fixture-explicit-observability-token-1234567890
      ;;
    missing)
      : > "$token_env"
      expected_token=''
      ;;
  esac
  original_environment="$(cat "$token_env")"
  (
    unset OBSERVABILITY_TOKEN PROCHARTS_ADMIN_PASSWORD
    ENV_FILE="$token_env"
    export DEPLOY_TEST_OBSERVABILITY_CAPTURE="$token_capture"
    export PROCHARTS_OBSERVABILITY_DEPLOY=off
    configure_caddy_public_host() { :; }
    ensure_market_data_url_env() { :; }
    ensure_scanner_url_env() { :; }
    ensure_redis_url_env() { :; }
    configure_backtester_client_ip_header() { :; }
    active_slot() { echo blue; }
    current_app_tag() { echo sha-a11d999; }
    preflight_release_target() { :; }
    validate_runtime_supabase_config() { :; }
    deploy_redis_service() { :; }
    run_supabase_migrations() { :; }
    market_data_deploy_disabled() { return 1; }
    deploy_market_data_service() { market_data_compose config >/dev/null; }
    deploy_scanner_service() { :; }
    deploy_data_quality_service() { :; }
    deploy_app_blue_green() { :; }
    main >/dev/null
  )
  if [[ "$(cat "$token_capture")" != "$expected_token" ]]; then
    echo "Expected $token_case observability credential to reach market-data Compose." >&2
    exit 1
  fi
  if [[ "$(cat "$token_env")" != "$original_environment" ]]; then
    echo 'Observability credential derivation changed the operator environment file.' >&2
    exit 1
  fi
done
if ! grep -Eq '^[[:space:]]+OBSERVABILITY_TOKEN:.*\$\{OBSERVABILITY_TOKEN:-\}' "$MARKET_DATA_COMPOSE"; then
  echo 'Market-data Compose must pass its inherited observability credential to the service.' >&2
  exit 1
fi

echo "deploy-vm tests passed"
