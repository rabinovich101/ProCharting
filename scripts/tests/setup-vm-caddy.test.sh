#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TEST_ROOT="$(mktemp -d)"
trap 'rm -rf "$TEST_ROOT"' EXIT

export PROCHARTS_APP_DIR="$TEST_ROOT/app"
export PROCHARTS_CADDYFILE="$TEST_ROOT/caddy/procharts.caddyfile"
export PROCHARTS_CADDY_LOG_DIR="$TEST_ROOT/log"
export PROCHARTS_CADDY_OVERRIDE="$TEST_ROOT/systemd/override.conf"
export PROCHARTS_ENV_FILE="$TEST_ROOT/app.env"
export PROCHARTS_HANDOFF_RETRY_DELAY_SECONDS=0
export PROCHARTS_MIGRATION_READY_ATTEMPTS=2
export PROCHARTS_PUBLIC_READY_ATTEMPTS=2

mkdir -p "$PROCHARTS_APP_DIR/.next"
touch "$PROCHARTS_APP_DIR/package.json" "$PROCHARTS_APP_DIR/.next/BUILD_ID" "$PROCHARTS_ENV_FILE"
printf 'SETUP_TEST_RUNTIME_MARKER=from-env-file\n' > "$PROCHARTS_ENV_FILE"

# shellcheck source=../setup-vm-caddy.sh
source "$REPO_ROOT/scripts/setup-vm-caddy.sh"

# Preserve the real command builder before replacing process operations with a
# state machine. A focused assertion below proves the migration process sources
# the same runtime env file as the old deployment.
eval "$(declare -f start_pm2_app | sed '1s/start_pm2_app/original_start_pm2_app/')"
eval "$(declare -f stop_pm2_app | sed '1s/stop_pm2_app/original_stop_pm2_app/')"
eval "$(declare -f probe_caddy_public | sed '1s/probe_caddy_public/original_probe_caddy_public/')"

# The real probe must exercise the Host header cloudflared preserves and must
# reject Caddy's misleading empty-200 response for an unmatched site route.
PROBE_CURL_LOG="$TEST_ROOT/probe-curl.log"
PROBE_CURL_BODY=""
curl() {
  printf '%s\n' "$*" >> "$PROBE_CURL_LOG"
  printf '%s' "$PROBE_CURL_BODY"
}
if original_probe_caddy_public; then
  echo "Expected an empty HTTP 200 body to fail the public app probe." >&2
  exit 1
fi
PROBE_CURL_BODY='not-json'
if original_probe_caddy_public; then
  echo "Expected an invalid health payload to fail the public app probe." >&2
  exit 1
fi
PROBE_CURL_BODY='{"status":"ok"}'
original_probe_caddy_public
grep -Fq -- "--header Host: ${CADDY_PUBLIC_HOST}" "$PROBE_CURL_LOG"
grep -Fq -- "http://127.0.0.1:${PUBLIC_PORT}/api/health" "$PROBE_CURL_LOG"
unset -f curl

LOG="$TEST_ROOT/events.log"
PUBLIC_OWNER=pm2
OLD_PM2=1
LEGACY_PM2=0
PERSISTED_OLD_PM2=1
PERSISTED_LEGACY_PM2=0
PM2_SAVE_CALLS=0
PM2_SAVE_FAIL_AT=0
LEGACY_HEALTH=0
LEGACY_START_HEALTH=1
PUBLIC_PM2_HEALTH=1
CADDY_PUBLIC_HEALTH=1
CADDY_LOOPBACK_HEALTH=1
BLUE_HEALTH=1
RUNNING_CADDY_PORT="$BLUE_PORT"
START_CADDY_MODE=healthy
START_ORIGINAL_MODE=healthy
CADDY_RESTARTS=0
CADDY_RELOADS=0
CADDY_ENABLED=0
RELOAD_CADDY_MODE=healthy
DISABLE_CADDY_MODE=healthy
PUBLIC_PM2_OWNS=1
LEGACY_PM2_OWNS=1
INSTALL_MODE=healthy
INSTALL_CALLS=0

log_event() {
  printf '%s\n' "$*" >> "$LOG"
}

require_prerequisites() {
  log_event require-prerequisites
}

install_caddy() {
  log_event install-caddy
}

caddy_owns_public_port() {
  [[ "$PUBLIC_OWNER" == caddy ]]
}

running_caddy_backend_port() {
  printf '%s\n' "$RUNNING_CADDY_PORT"
}

port_is_listening() {
  case "$1" in
    "$PUBLIC_PORT") [[ "$PUBLIC_OWNER" != free ]] ;;
    "$LEGACY_PORT") [[ "$LEGACY_PM2" -eq 1 ]] ;;
    *) return 1 ;;
  esac
}

probe_app_port() {
  case "$1" in
    "$PUBLIC_PORT")
      if [[ "$PUBLIC_OWNER" == caddy ]]; then
        [[ "$CADDY_LOOPBACK_HEALTH" -eq 1 ]]
      else
        [[ "$PUBLIC_OWNER" == pm2 && "$PUBLIC_PM2_HEALTH" -eq 1 ]]
      fi
      ;;
    "$LEGACY_PORT") [[ "$LEGACY_PM2" -eq 1 && "$LEGACY_HEALTH" -eq 1 ]] ;;
    "$BLUE_PORT") [[ "$BLUE_HEALTH" -eq 1 ]] ;;
    *) return 1 ;;
  esac
}

probe_caddy_public() {
  [[ "$PUBLIC_OWNER" == caddy ]] || return 1
  if [[ "$CADDY_PUBLIC_HEALTH" == config ]]; then
    grep -Fq 'http://:3000 {' "$CADDYFILE" &&
      grep -Fq 'bind 127.0.0.1' "$CADDYFILE"
    return
  fi
  [[ "$CADDY_PUBLIC_HEALTH" -eq 1 ]]
}

pm2_process_exists() {
  case "$1" in
    "$APP_NAME") [[ "$OLD_PM2" -eq 1 ]] ;;
    "$LEGACY_APP_NAME") [[ "$LEGACY_PM2" -eq 1 ]] ;;
    *) return 1 ;;
  esac
}

pm2_owns_port() {
  case "$1:$2" in
    "$APP_NAME:$PUBLIC_PORT") [[ "$OLD_PM2" -eq 1 && "$PUBLIC_PM2_OWNS" -eq 1 ]] ;;
    "$LEGACY_APP_NAME:$LEGACY_PORT") [[ "$LEGACY_PM2" -eq 1 && "$LEGACY_PM2_OWNS" -eq 1 ]] ;;
    *) return 1 ;;
  esac
}

runner_has_pm2() {
  return 0
}

run_as_runner() {
  if [[ "${1:-}" == pm2 && "${2:-}" == save ]]; then
    PM2_SAVE_CALLS=$((PM2_SAVE_CALLS + 1))
    log_event "pm2-save $PM2_SAVE_CALLS"
    [[ "$PM2_SAVE_FAIL_AT" -ne "$PM2_SAVE_CALLS" ]] || return 1
    PERSISTED_OLD_PM2="$OLD_PM2"
    PERSISTED_LEGACY_PM2="$LEGACY_PM2"
  elif [[ "${1:-}" == pm2 && "${2:-}" == delete && "${3:-}" == "$APP_NAME" ]]; then
    log_event "pm2-delete-memory $APP_NAME"
    OLD_PM2=0
    [[ "$PUBLIC_OWNER" != pm2 ]] || PUBLIC_OWNER=free
  fi
  return 0
}

start_pm2_app() {
  local name="$1" port="$2" persist="${3:-true}"
  log_event "start-pm2 $name $port env=$ENV_FILE persist=$persist"
  case "$name" in
    "$APP_NAME")
      [[ "$START_ORIGINAL_MODE" != fail ]] || return 1
      OLD_PM2=1
      PUBLIC_OWNER=pm2
      if [[ "$START_ORIGINAL_MODE" == unhealthy ]]; then
        PUBLIC_PM2_HEALTH=0
      else
        PUBLIC_PM2_HEALTH=1
      fi
      ;;
    "$LEGACY_APP_NAME")
      LEGACY_PM2=1
      LEGACY_HEALTH="$LEGACY_START_HEALTH"
      ;;
  esac
  [[ "$persist" == false ]] || run_as_runner pm2 save
}

stop_pm2_app() {
  local name="$1"
  log_event "stop-pm2 $name"
  case "$name" in
    "$APP_NAME")
      OLD_PM2=0
      [[ "$PUBLIC_OWNER" != pm2 ]] || PUBLIC_OWNER=free
      ;;
    "$LEGACY_APP_NAME")
      LEGACY_PM2=0
      LEGACY_HEALTH=0
      ;;
  esac
  run_as_runner pm2 save
}

validate_caddyfile() {
  log_event "validate $1"
  grep -Fq 'reverse_proxy 127.0.0.1:' "$1"
  ! grep -Fq '__ACTIVE_PORT__' "$1"
}

chown() {
  log_event "chown $*"
}

repair_caddy_log_file() {
  log_event "repair-caddy-log $CADDY_LOG_FILE"
}

install() {
  local source_file="${*: -2:1}" destination="${*: -1}"
  INSTALL_CALLS=$((INSTALL_CALLS + 1))
  log_event "install $*"
  if [[ "$INSTALL_MODE" == fail ]]; then
    return 1
  fi
  command cp "$source_file" "$destination"
  command chmod 0664 "$destination"
  if [[ "$INSTALL_MODE" == fail_once_partial && "$INSTALL_CALLS" -eq 1 ]]; then
    return 1
  fi
}

systemctl() {
  log_event "systemctl $*"
  case "$1" in
    enable)
      CADDY_ENABLED=1
      ;;
    is-enabled)
      [[ "$CADDY_ENABLED" -eq 1 ]]
      ;;
    restart)
      CADDY_RESTARTS=$((CADDY_RESTARTS + 1))
      if [[ "$START_CADDY_MODE" == healthy ||
        ("$START_CADDY_MODE" == fail_once && "$CADDY_RESTARTS" -gt 1) ]]; then
        PUBLIC_OWNER=caddy
        RUNNING_CADDY_PORT="$(caddyfile_backend_port "$CADDYFILE")"
        return 0
      fi
      return 1
      ;;
    reload)
      CADDY_RELOADS=$((CADDY_RELOADS + 1))
      if [[ "$RELOAD_CADDY_MODE" == fail ||
        ("$RELOAD_CADDY_MODE" == fail_once && "$CADDY_RELOADS" -eq 1) ]]; then
        return 1
      fi
      [[ "$PUBLIC_OWNER" == caddy ]] || return 1
      RUNNING_CADDY_PORT="$(caddyfile_backend_port "$CADDYFILE")"
      ;;
    stop)
      [[ "$PUBLIC_OWNER" != caddy ]] || PUBLIC_OWNER=free
      ;;
    disable)
      [[ "$DISABLE_CADDY_MODE" == healthy ]] || return 1
      CADDY_ENABLED=0
      ;;
  esac
}

show_listener() {
  log_event "show-listener $1"
}

print_next_step() {
  log_event next-step
}

reset_case() {
  : > "$LOG"
  rm -f "$CADDYFILE" "$CADDY_OVERRIDE"
  PUBLIC_OWNER=pm2
  OLD_PM2=1
  LEGACY_PM2=0
  PERSISTED_OLD_PM2=1
  PERSISTED_LEGACY_PM2=0
  PM2_SAVE_CALLS=0
  PM2_SAVE_FAIL_AT=0
  LEGACY_HEALTH=0
  LEGACY_START_HEALTH=1
  PUBLIC_PM2_HEALTH=1
  CADDY_PUBLIC_HEALTH=1
  CADDY_LOOPBACK_HEALTH=1
  BLUE_HEALTH=1
  RUNNING_CADDY_PORT="$BLUE_PORT"
  START_CADDY_MODE=healthy
  START_ORIGINAL_MODE=healthy
  CADDY_RESTARTS=0
  CADDY_RELOADS=0
  CADDY_ENABLED=0
  RELOAD_CADDY_MODE=healthy
  DISABLE_CADDY_MODE=healthy
  PUBLIC_PM2_OWNS=1
  LEGACY_PM2_OWNS=1
  INSTALL_MODE=healthy
  INSTALL_CALLS=0
}

assert_log_contains() {
  grep -Fq -- "$1" "$LOG" || {
    echo "Expected setup log to contain: $1" >&2
    exit 1
  }
}

assert_log_absent() {
  if grep -Fq -- "$1" "$LOG"; then
    echo "Expected setup log not to contain: $1" >&2
    exit 1
  fi
}

assert_log_count() {
  local expected="$1" pattern="$2" actual
  actual="$(grep -Fc -- "$pattern" "$LOG" || true)"
  [[ "$actual" == "$expected" ]] || {
    echo "Expected '$pattern' $expected times, found $actual." >&2
    exit 1
  }
}

assert_before() {
  local first="$1" second="$2" first_line second_line
  first_line="$(grep -nF -- "$first" "$LOG" | head -1 | cut -d: -f1)"
  second_line="$(grep -nF -- "$second" "$LOG" | head -1 | cut -d: -f1)"
  [[ -n "$first_line" && -n "$second_line" && "$first_line" -lt "$second_line" ]] || {
    echo "Expected '$first' before '$second'." >&2
    exit 1
  }
}

# Happy path: the duplicate is healthy before the only live process is removed,
# and Caddy is started only after port 3000 is released.
reset_case
mkdir -p "$CADDY_LOG_DIR"
touch "$CADDY_LOG_FILE"
main
assert_before "start-pm2 $LEGACY_APP_NAME $LEGACY_PORT" "stop-pm2 $APP_NAME"
assert_before "start-pm2 $LEGACY_APP_NAME $LEGACY_PORT" "install -o root -g $RUNNER_GROUP -m 0664"
assert_before "stop-pm2 $APP_NAME" "systemctl restart caddy"
assert_log_contains "install -o root -g $RUNNER_GROUP -m 0664"
assert_log_contains "chown caddy:caddy $CADDY_LOG_DIR"
assert_log_contains "repair-caddy-log $CADDY_LOG_FILE"
assert_log_contains "systemctl daemon-reload"
grep -Fq "reverse_proxy 127.0.0.1:${LEGACY_PORT}" "$CADDYFILE"
grep -Fq 'http://:3000 {' "$CADDYFILE"
grep -Fq 'bind 127.0.0.1' "$CADDYFILE"
grep -Fq "ExecStart=/usr/bin/caddy run --config ${CADDYFILE}" "$CADDY_OVERRIDE"
[[ "$PUBLIC_OWNER" == caddy && "$OLD_PM2" -eq 0 && "$LEGACY_PM2" -eq 1 ]]

# The duplicate failing its probe must leave the existing public process alone.
reset_case
LEGACY_START_HEALTH=0
if main; then
  echo "Expected an unhealthy migration app to abort setup." >&2
  exit 1
fi
assert_log_absent "stop-pm2 $APP_NAME"
assert_log_absent "systemctl restart caddy"
[[ ! -e "$CADDYFILE" && ! -e "$CADDY_OVERRIDE" ]]
[[ "$PUBLIC_OWNER" == pm2 && "$OLD_PM2" -eq 1 ]]

# A missing runtime env file can still yield a 200 page, so it must fail before
# Caddy's config/override is written or the live process is touched.
reset_case
rm -f "$ENV_FILE"
if main; then
  echo "Expected a missing runtime env file to abort setup." >&2
  exit 1
fi
assert_log_absent "stop-pm2 $APP_NAME"
assert_log_absent "systemctl restart caddy"
[[ ! -e "$CADDYFILE" && ! -e "$CADDY_OVERRIDE" ]]
printf 'SETUP_TEST_RUNTIME_MARKER=from-env-file\n' > "$ENV_FILE"

# A foreign listener must not be accepted merely because a stale pm2 record has
# the expected name.
reset_case
PUBLIC_PM2_OWNS=0
if main; then
  echo "Expected a foreign public listener to abort setup." >&2
  exit 1
fi
assert_log_absent "stop-pm2 $APP_NAME"
assert_log_absent "systemctl restart caddy"

# A failed config install occurs only after the proven duplicate is persisted;
# the original public process still remains untouched.
reset_case
INSTALL_MODE=fail
if main; then
  echo "Expected a failed Caddyfile install to abort setup." >&2
  exit 1
fi
assert_log_absent "stop-pm2 $APP_NAME"
assert_log_absent "systemctl restart caddy"
[[ "$PUBLIC_OWNER" == pm2 && "$OLD_PM2" -eq 1 && "$LEGACY_PM2" -eq 1 ]]

# If Caddy cannot claim/serve the port, the old process is recreated on 3000 and
# the temporary duplicate is removed.
reset_case
START_CADDY_MODE=fail
if main; then
  echo "Expected a failed Caddy start to fail setup after rollback." >&2
  exit 1
fi
assert_before "systemctl restart caddy" "start-pm2 $APP_NAME $PUBLIC_PORT"
assert_log_contains "systemctl disable caddy"
assert_before "systemctl disable caddy" "stop-pm2 $LEGACY_APP_NAME"
[[ "$PUBLIC_OWNER" == pm2 && "$OLD_PM2" -eq 1 && "$LEGACY_PM2" -eq 0 ]]

# A loopback-only success is not enough after Caddy starts: cloudflared keeps
# the production Host, so an empty/unmatched public route must restore pm2.
reset_case
CADDY_PUBLIC_HEALTH=0
if main; then
  echo "Expected a broken public Host route to fail setup after rollback." >&2
  exit 1
fi
assert_before "systemctl restart caddy" "start-pm2 $APP_NAME $PUBLIC_PORT"
assert_log_contains "systemctl disable caddy"
[[ "$CADDY_LOOPBACK_HEALTH" -eq 1 ]]
[[ "$PUBLIC_OWNER" == pm2 && "$OLD_PM2" -eq 1 && "$LEGACY_PM2" -eq 0 ]]

# If Caddy cannot be disabled after rollback, keep the healthy 3003 process in
# the pm2 dump so either boot-time port winner still has a working backend.
reset_case
START_CADDY_MODE=fail
DISABLE_CADDY_MODE=fail
if main; then
  echo "Expected ambiguous Caddy boot state to fail setup." >&2
  exit 1
fi
[[ "$PUBLIC_OWNER" == pm2 && "$OLD_PM2" -eq 1 && "$LEGACY_PM2" -eq 1 ]]
assert_log_absent "stop-pm2 $LEGACY_APP_NAME"

# If restoring/saving the original pm2 process fails, Caddy is still enabled.
# It reclaims 3000 and continues proxying the proven 3003 fallback.
reset_case
START_CADDY_MODE=fail_once
START_ORIGINAL_MODE=fail
if main; then
  echo "Expected failed pm2 restoration to fail setup after Caddy failback." >&2
  exit 1
fi
[[ "$PUBLIC_OWNER" == caddy && "$OLD_PM2" -eq 0 && "$LEGACY_PM2" -eq 1 ]]
assert_log_count 2 "systemctl restart caddy"
assert_log_absent "systemctl disable caddy"

# A restored process is only an in-memory candidate until it answers. If it
# starts but never becomes healthy, the reboot dump remains on the proven 3003
# fallback and Caddy reclaims the public port.
reset_case
START_CADDY_MODE=fail_once
START_ORIGINAL_MODE=unhealthy
if main; then
  echo "Expected an unhealthy restored pm2 process to fail back to Caddy." >&2
  exit 1
fi
[[ "$PUBLIC_OWNER" == caddy && "$OLD_PM2" -eq 0 && "$LEGACY_PM2" -eq 1 ]]
[[ "$PERSISTED_OLD_PM2" -eq 0 && "$PERSISTED_LEGACY_PM2" -eq 1 ]]
assert_log_contains "start-pm2 $APP_NAME $PUBLIC_PORT env=$ENV_FILE persist=false"
assert_log_absent "systemctl disable caddy"

# A healthy restoration whose pm2 save fails is handled the same way: because
# it was not saved before the probe, the old dump cannot resurrect it on 3000.
reset_case
START_CADDY_MODE=fail_once
PM2_SAVE_FAIL_AT=3
if main; then
  echo "Expected a failed restoration save to fail back to Caddy." >&2
  exit 1
fi
[[ "$PUBLIC_OWNER" == caddy && "$OLD_PM2" -eq 0 && "$LEGACY_PM2" -eq 1 ]]
[[ "$PERSISTED_OLD_PM2" -eq 0 && "$PERSISTED_LEGACY_PM2" -eq 1 ]]
assert_log_contains "pm2-save 3"
assert_log_absent "systemctl disable caddy"

# If that fallback Caddy restart itself cannot serve the production Host, stop
# it and recreate the healthy pm2 candidate instead of discarding both paths.
reset_case
START_CADDY_MODE=fail_once
PM2_SAVE_FAIL_AT=3
CADDY_PUBLIC_HEALTH=0
if main; then
  echo "Expected an unproved fallback Caddy route to keep setup failed." >&2
  exit 1
fi
[[ "$PUBLIC_OWNER" == pm2 && "$OLD_PM2" -eq 1 && "$LEGACY_PM2" -eq 1 ]]
[[ "$PERSISTED_OLD_PM2" -eq 0 && "$PERSISTED_LEGACY_PM2" -eq 1 ]]
assert_log_contains "systemctl stop caddy"
assert_log_count 2 "start-pm2 $APP_NAME $PUBLIC_PORT env=$ENV_FILE persist=false"

# Same-backend repair is transactional even when the candidate reload fails.
# The exact old Host-matcher file and its live backend remain untouched.
reset_case
PUBLIC_OWNER=caddy
OLD_PM2=0
LEGACY_PM2=0
CADDY_ENABLED=1
RUNNING_CADDY_PORT="$BLUE_PORT"
mkdir -p "$(dirname "$CADDYFILE")"
sed -e 's|http://:3000 {|http://127.0.0.1:3000 {|' \
  -e '/^[[:space:]]*bind 127[.]0[.]0[.]1$/d' \
  -e "s/__ACTIVE_PORT__/${BLUE_PORT}/g" "$TEMPLATE" > "$CADDYFILE"
command cp "$CADDYFILE" "$TEST_ROOT/repair-reload.before"
CADDY_PUBLIC_HEALTH=config
RELOAD_CADDY_MODE=fail_once
if refresh_running_caddy_config "$BLUE_PORT"; then
  echo "Expected a failed same-backend Caddy reload to fail repair." >&2
  exit 1
fi
command cmp -s "$TEST_ROOT/repair-reload.before" "$CADDYFILE"
[[ "$RUNNING_CADDY_PORT" == "$BLUE_PORT" ]]
assert_log_count 2 "systemctl reload caddy"
assert_log_absent "start-pm2"
assert_log_absent "stop-pm2"

# A candidate that reloads but fails its public Host probe gets the same exact
# rollback; it is never enough that the backend port stayed constant.
reset_case
PUBLIC_OWNER=caddy
OLD_PM2=0
LEGACY_PM2=0
CADDY_ENABLED=1
RUNNING_CADDY_PORT="$BLUE_PORT"
mkdir -p "$(dirname "$CADDYFILE")"
sed -e 's|http://:3000 {|http://127.0.0.1:3000 {|' \
  -e '/^[[:space:]]*bind 127[.]0[.]0[.]1$/d' \
  -e "s/__ACTIVE_PORT__/${BLUE_PORT}/g" "$TEMPLATE" > "$CADDYFILE"
command cp "$CADDYFILE" "$TEST_ROOT/repair-probe.before"
CADDY_PUBLIC_HEALTH=0
if refresh_running_caddy_config "$BLUE_PORT"; then
  echo "Expected a failed same-backend public probe to fail repair." >&2
  exit 1
fi
command cmp -s "$TEST_ROOT/repair-probe.before" "$CADDYFILE"
[[ "$RUNNING_CADDY_PORT" == "$BLUE_PORT" ]]
assert_log_count 2 "systemctl reload caddy"
assert_log_absent "start-pm2"
assert_log_absent "stop-pm2"

# If even the exact-file reload cannot be confirmed, setup says the state is
# ambiguous and still leaves every backend process alone.
reset_case
PUBLIC_OWNER=caddy
OLD_PM2=0
LEGACY_PM2=0
CADDY_ENABLED=1
RUNNING_CADDY_PORT="$BLUE_PORT"
mkdir -p "$(dirname "$CADDYFILE")"
sed -e 's|http://:3000 {|http://127.0.0.1:3000 {|' \
  -e '/^[[:space:]]*bind 127[.]0[.]0[.]1$/d' \
  -e "s/__ACTIVE_PORT__/${BLUE_PORT}/g" "$TEMPLATE" > "$CADDYFILE"
command cp "$CADDYFILE" "$TEST_ROOT/repair-ambiguous.before"
CADDY_PUBLIC_HEALTH=config
RELOAD_CADDY_MODE=fail
if refresh_running_caddy_config "$BLUE_PORT" 2> "$TEST_ROOT/repair-ambiguous.err"; then
  echo "Expected an unconfirmed same-backend rollback to fail repair." >&2
  exit 1
fi
grep -Fq 'prior Caddy config could not be confirmed' "$TEST_ROOT/repair-ambiguous.err"
command cmp -s "$TEST_ROOT/repair-ambiguous.before" "$CADDYFILE"
[[ "$RUNNING_CADDY_PORT" == "$BLUE_PORT" ]]
assert_log_absent "start-pm2"
assert_log_absent "stop-pm2"

# A stopped-Caddy candidate install may fail after modifying the destination.
# Its pre-install snapshot must survive and be restored byte-for-byte.
reset_case
PUBLIC_OWNER=free
OLD_PM2=0
LEGACY_PM2=0
mkdir -p "$(dirname "$CADDYFILE")"
sed "s/__ACTIVE_PORT__/${BLUE_PORT}/g" "$TEMPLATE" > "$CADDYFILE"
command cp "$CADDYFILE" "$TEST_ROOT/stopped-install.before"
INSTALL_MODE=fail_once_partial
if start_caddy_from_persisted_backend "$BLUE_PORT"; then
  echo "Expected a partial stopped-Caddy config install to fail." >&2
  exit 1
fi
command cmp -s "$TEST_ROOT/stopped-install.before" "$CADDYFILE"
assert_log_absent "systemctl restart caddy"

# The occupied-port legacy recovery branch uses the same exact-file guarantee.
reset_case
mkdir -p "$(dirname "$CADDYFILE")"
sed "s/__ACTIVE_PORT__/${BLUE_PORT}/g" "$TEMPLATE" > "$CADDYFILE"
command cp "$CADDYFILE" "$TEST_ROOT/legacy-install.before"
INSTALL_MODE=fail_once_partial
if render_legacy_caddyfile; then
  echo "Expected a partial legacy Caddyfile install to fail." >&2
  exit 1
fi
command cmp -s "$TEST_ROOT/legacy-install.before" "$CADDYFILE"

# A post-release rerun validates the persisted backend but never rewrites it to
# the now-dead migration port and never touches pm2.
reset_case
PUBLIC_OWNER=caddy
OLD_PM2=0
LEGACY_PM2=0
LEGACY_HEALTH=0
mkdir -p "$(dirname "$CADDYFILE")"
sed "s/__ACTIVE_PORT__/${BLUE_PORT}/g" "$TEMPLATE" > "$CADDYFILE"
command cp "$CADDYFILE" "$TEST_ROOT/caddyfile.before"
main
command cmp -s "$TEST_ROOT/caddyfile.before" "$CADDYFILE"
assert_log_absent "stop-pm2"
assert_log_absent "start-pm2"
assert_log_absent "systemctl restart caddy"
assert_log_contains "systemctl enable caddy"

# The exact production incident is self-healing: an old Host-matcher config has
# a healthy backend and matching live port, but the production Host is blank.
# Setup rewrites the same backend through the current template and reloads it.
: > "$LOG"
sed -e 's|http://:3000 {|http://127.0.0.1:3000 {|' \
  -e '/^[[:space:]]*bind 127[.]0[.]0[.]1$/d' \
  -e "s/__ACTIVE_PORT__/${BLUE_PORT}/g" "$TEMPLATE" > "$CADDYFILE"
CADDY_PUBLIC_HEALTH=config
main
assert_log_contains "systemctl reload caddy"
grep -Fq 'http://:3000 {' "$CADDYFILE"
grep -Fq 'bind 127.0.0.1' "$CADDYFILE"
! grep -Fq 'http://127.0.0.1:3000 {' "$CADDYFILE"
[[ "$RUNNING_CADDY_PORT" == "$BLUE_PORT" ]]
CADDY_PUBLIC_HEALTH=1

# The idempotent branch also exercises the public Host. A healthy backend and
# loopback route must not hide Caddy returning an unmatched empty response.
: > "$LOG"
CADDY_PUBLIC_HEALTH=0
if main; then
  echo "Expected a broken public Host route to fail an idempotent setup check." >&2
  exit 1
fi
assert_log_absent "systemctl enable caddy"
CADDY_PUBLIC_HEALTH=1

# A healthy persisted slot and a healthy but different live Caddy slot is still
# ambiguous; setup must not bless that state as reboot-safe.
: > "$LOG"
RUNNING_CADDY_PORT="$GREEN_PORT"
if main; then
  echo "Expected persisted/live Caddy backend mismatch to fail setup." >&2
  exit 1
fi
assert_log_absent "systemctl enable caddy"

# If Caddy is stopped after a real release, setup restarts it against the
# healthy persisted slot instead of replacing that file with port 3003.
: > "$LOG"
PUBLIC_OWNER=free
RUNNING_CADDY_PORT="$BLUE_PORT"
command cp "$CADDYFILE" "$TEST_ROOT/caddyfile.stopped"
main
command cmp -s "$TEST_ROOT/caddyfile.stopped" "$CADDYFILE"
assert_log_contains "systemctl restart caddy"
assert_log_contains "repair-caddy-log $CADDY_LOG_FILE"
assert_log_absent "start-pm2"
assert_log_absent "stop-pm2"
[[ "$PUBLIC_OWNER" == caddy ]]

# A stopped service with the old Host matcher is upgraded on disk before Caddy
# starts, and the same persisted backend remains selected.
: > "$LOG"
PUBLIC_OWNER=free
sed -e 's|http://:3000 {|http://127.0.0.1:3000 {|' \
  -e '/^[[:space:]]*bind 127[.]0[.]0[.]1$/d' \
  -e "s/__ACTIVE_PORT__/${BLUE_PORT}/g" "$TEMPLATE" > "$CADDYFILE"
CADDY_PUBLIC_HEALTH=config
main
assert_log_contains "systemctl restart caddy"
grep -Fq 'http://:3000 {' "$CADDYFILE"
grep -Fq 'bind 127.0.0.1' "$CADDYFILE"
[[ "$PUBLIC_OWNER" == caddy && "$RUNNING_CADDY_PORT" == "$BLUE_PORT" ]]
CADDY_PUBLIC_HEALTH=1

# Recovery must prove the public Host after restarting a stopped Caddy, not
# merely accept the same backend through Caddy's loopback Host route.
: > "$LOG"
PUBLIC_OWNER=free
CADDY_PUBLIC_HEALTH=0
CADDY_ENABLED=0
if main; then
  echo "Expected stopped-Caddy recovery to reject a broken public Host route." >&2
  exit 1
fi
assert_log_contains "systemctl restart caddy"
assert_log_contains "systemctl stop caddy"
assert_log_contains "systemctl disable caddy"
[[ "$CADDY_LOOPBACK_HEALTH" -eq 1 && "$PUBLIC_OWNER" == free && "$CADDY_ENABLED" -eq 0 ]]
CADDY_PUBLIC_HEALTH=1

# Exercise the real pm2 command builder with a recorder: the runner command must
# receive /etc-style runtime config before starting the migration process.
RUNNER_COMMAND_LOG="$TEST_ROOT/runner-command.log"
: > "$RUNNER_COMMAND_LOG"
export RUNNER_COMMAND_LOG
mkdir -p "$TEST_ROOT/bin"
cat > "$TEST_ROOT/bin/pm2" <<'STUB'
#!/usr/bin/env bash
printf 'pm2-marker=%s args=%s\n' "${SETUP_TEST_RUNTIME_MARKER:-missing}" "$*" >> "$RUNNER_COMMAND_LOG"
if [[ "$1" == save && "${RUNNER_FAIL_SAVE:-0}" -eq 1 ]]; then
  exit 1
fi
STUB
chmod +x "$TEST_ROOT/bin/pm2"
RUNNER_FAIL_SAVE=0
export RUNNER_FAIL_SAVE
run_as_runner() {
  printf '%s\n' "$*" >> "$RUNNER_COMMAND_LOG"
  env PATH="$TEST_ROOT/bin:$PATH" "$@"
}
pm2_process_exists() {
  return 1
}
original_start_pm2_app "$LEGACY_APP_NAME" "$LEGACY_PORT"
grep -Fq 'source "$env_file"' "$RUNNER_COMMAND_LOG"
grep -Fq "$ENV_FILE" "$RUNNER_COMMAND_LOG"
grep -Fq "$LEGACY_APP_NAME" "$RUNNER_COMMAND_LOG"
grep -Fq "$LEGACY_PORT" "$RUNNER_COMMAND_LOG"
grep -Fq 'pm2-marker=from-env-file args=start npm' "$RUNNER_COMMAND_LOG"

# Recovery candidates can be started without mutating the reboot dump. The
# caller saves only after the candidate passes its health probe.
: > "$RUNNER_COMMAND_LOG"
original_start_pm2_app "$APP_NAME" "$PUBLIC_PORT" false
if grep -Fq 'args=save' "$RUNNER_COMMAND_LOG"; then
  echo "Expected an unpersisted pm2 candidate not to run pm2 save." >&2
  exit 1
fi

# pm2's reboot dump is part of the transaction, not optional housekeeping.
RUNNER_FAIL_SAVE=1
if original_start_pm2_app "$LEGACY_APP_NAME" "$LEGACY_PORT"; then
  echo "Expected a failed pm2 save after start to fail the handoff." >&2
  exit 1
fi
pm2_process_exists() {
  return 0
}
if original_stop_pm2_app "$APP_NAME"; then
  echo "Expected a failed pm2 save after delete to fail the handoff." >&2
  exit 1
fi

# Keep the official install contract under test even though apt is not invoked
# by this hermetic harness.
grep -Fq "debian.deb.txt" "$REPO_ROOT/scripts/setup-vm-caddy.sh"
grep -Fq "chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg" "$REPO_ROOT/scripts/setup-vm-caddy.sh"
grep -Fq "chmod o+r /etc/apt/sources.list.d/caddy-stable.list" "$REPO_ROOT/scripts/setup-vm-caddy.sh"
grep -Fq 'caddy adapt --config "$1" --adapter caddyfile' "$REPO_ROOT/scripts/setup-vm-caddy.sh"

# The real repair primitive must preserve content, enforce mode 0640, and refuse
# both symlinks and special files without following or blocking on them.
SAFE_LOG="$TEST_ROOT/repair-regular.log"
printf 'sentinel\n' > "$SAFE_LOG"
chmod 0600 "$SAFE_LOG"
repair_regular_file_owner "$SAFE_LOG" "$(id -u)" "$(id -g)"
grep -Fxq sentinel "$SAFE_LOG"
[[ "$(node -e 'const fs=require("node:fs"); process.stdout.write((fs.statSync(process.argv[1]).mode & 0o777).toString(8))' "$SAFE_LOG")" == 640 ]]

SAFE_TARGET="$TEST_ROOT/repair-target.txt"
SAFE_LINK="$TEST_ROOT/repair-link.log"
printf 'do-not-touch\n' > "$SAFE_TARGET"
ln -s "$SAFE_TARGET" "$SAFE_LINK"
if repair_regular_file_owner "$SAFE_LINK" "$(id -u)" "$(id -g)"; then
  echo "Expected Caddy log repair to reject a symlink." >&2
  exit 1
fi
grep -Fxq do-not-touch "$SAFE_TARGET"

SAFE_FIFO="$TEST_ROOT/repair-fifo.log"
mkfifo "$SAFE_FIFO"
if repair_regular_file_owner "$SAFE_FIFO" "$(id -u)" "$(id -g)"; then
  echo "Expected Caddy log repair to reject a special file." >&2
  exit 1
fi

echo "setup-vm-caddy tests passed"
