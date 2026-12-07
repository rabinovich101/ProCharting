#!/usr/bin/env bash
set -euo pipefail

# scripts/deploy-alerts.sh with docker and curl stubbed on PATH.
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TEST_DIR="$(mktemp -d)"
trap 'rm -rf "$TEST_DIR"' EXIT
mkdir -p "$TEST_DIR/bin" "$TEST_DIR/runtime"
printf 'POSTGRES_PASSWORD=test-only\n' > "$TEST_DIR/runtime/.env"
LOG="$TEST_DIR/calls.log"

cat > "$TEST_DIR/bin/docker" <<'STUB'
#!/usr/bin/env bash
printf 'docker %s | ALERTS_IMAGE=%s\n' "$*" "${ALERTS_IMAGE:-}" >> "$DEPLOY_ALERTS_TEST_LOG"
case "${DEPLOY_ALERTS_TEST_MODE:-ok}:$*" in
  pull_fail:*" pull") exit 1 ;;
  up_fail:*" up "*) exit 1 ;;
esac
exit 0
STUB
cat > "$TEST_DIR/bin/curl" <<'STUB'
#!/usr/bin/env bash
printf 'curl %s\n' "$*" >> "$DEPLOY_ALERTS_TEST_LOG"
[[ "${DEPLOY_ALERTS_TEST_MODE:-ok}" == unhealthy ]] && exit 22
exit 0
STUB
cat > "$TEST_DIR/bin/sleep" <<'STUB'
#!/usr/bin/env bash
exit 0
STUB
chmod +x "$TEST_DIR/bin/docker" "$TEST_DIR/bin/curl" "$TEST_DIR/bin/sleep"

run() {
  : > "$LOG"
  PATH="$TEST_DIR/bin:$PATH" \
    DEPLOY_ALERTS_TEST_LOG="$LOG" \
    PROCHARTING_SUPABASE_RUNTIME_DIR="${RUNTIME_DIR:-$TEST_DIR/runtime}" \
    PROCHARTS_IMAGE_TAG=sha-abc1234 \
    PROCHARTS_ALERTS_HEALTH_ATTEMPTS=2 \
    "$@" bash "$REPO_ROOT/scripts/deploy-alerts.sh"
}

fail() {
  echo "FAIL: $1" >&2
  cat "$LOG" >&2
  exit 1
}

# Off: nothing runs.
output="$(run env PROCHARTS_ALERTS_DEPLOY=off)"
[[ "$output" == *"Skipping alerts deployment"* ]] || fail "off must skip"
[[ ! -s "$LOG" ]] || fail "off must not call docker"

# Healthy: pull, start with the release image and the runtime env file, probe health.
run env DEPLOY_ALERTS_TEST_MODE=ok > /dev/null || fail "a healthy deploy must succeed"
grep -q "compose --env-file $TEST_DIR/runtime/.env -f $REPO_ROOT/services/alerts/docker-compose.yml pull | ALERTS_IMAGE=ghcr.io/rabinovich101/procharting-alerts:sha-abc1234" "$LOG" ||
  fail "pull must use the release image and the runtime env file"
grep -q " up -d --no-build --pull never --wait " "$LOG" || fail "start must not build or pull again"
grep -q "curl .*http://127.0.0.1:8097/health" "$LOG" || fail "health must be probed on 8097"

# A missing Supabase runtime, a failed pull, a failed start and a failed probe all exit non-zero,
# which deploy-vm.sh reports without failing the release.
if RUNTIME_DIR="$TEST_DIR/missing" run env > /dev/null 2>&1; then fail "a missing runtime must fail"; fi
if run env DEPLOY_ALERTS_TEST_MODE=pull_fail > /dev/null 2>&1; then fail "a failed pull must fail"; fi
grep -c " pull " "$LOG" | grep -qx 3 || fail "the pull must be tried three times"
! grep -q " up " "$LOG" || fail "nothing may start after a failed pull"
if run env DEPLOY_ALERTS_TEST_MODE=up_fail > /dev/null 2>&1; then fail "a failed start must fail"; fi
grep -q "logs --tail=120 alerts" "$LOG" || fail "a failed start must print the logs"
if run env DEPLOY_ALERTS_TEST_MODE=unhealthy > /dev/null 2>&1; then fail "a failed probe must fail"; fi
grep -q "logs --tail=120 alerts" "$LOG" || fail "a failed probe must print the logs"

# deploy-vm.sh runs it after data-quality and never fails a release on it.
grep -q 'bash "$ROOT_DIR/scripts/deploy-alerts.sh"; then' "$REPO_ROOT/scripts/deploy-vm.sh" ||
  fail "deploy-vm.sh must tolerate an alerts failure"

echo "deploy-alerts tests passed"
