#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
test_directory="$(mktemp -d)"
trap 'rm -rf -- "$test_directory"' EXIT
mkdir "$test_directory/bin"

export CLEANUP_SCRIPT="$repository_root/infra/github-runner/cleanup.sh"
export DOCKER_CALLS="$test_directory/docker-calls"
export TEST_HOST=procharts-ci TEST_WORKER=0 TEST_LISTENER=0 TEST_LOCK_BUSY=0 TEST_DOCKER_FAILURE=0
export TEST_PLAYWRIGHT_IMAGES=1 TEST_KEEPER=1
export GITHUB_ACTIONS=true RUNNER_NAME=procharts-ci
export DOCKER_HOST=tcp://remote.example:2376 DOCKER_CONTEXT=remote DOCKER_TLS_VERIFY=1

cat > "$test_directory/bin/hostname" <<'SH'
#!/usr/bin/env bash
echo "$TEST_HOST"
SH
cat > "$test_directory/bin/pgrep" <<'SH'
#!/usr/bin/env bash
case "$2" in
  Runner.Worker) [[ $TEST_WORKER == 1 ]] ;;
  Runner.Listener) [[ $TEST_LISTENER == 1 ]] ;;
  *) exit 2 ;;
esac
SH
cat > "$test_directory/bin/df" <<'SH'
#!/usr/bin/env bash
echo 'Fixture disk: 30 GB free'
SH
cat > "$test_directory/bin/docker" <<'SH'
#!/usr/bin/env bash
[[ $DOCKER_HOST == unix:///var/run/docker.sock && -z ${DOCKER_CONTEXT:-} && -z ${DOCKER_TLS_VERIFY:-} ]] || exit 91
printf '%s\n' "$*" >> "$DOCKER_CALLS"
case "$1 $2" in
  'ps --all')
    echo 'abandoned buildx_buildkit_builder-3b983cec-60b1-41ab-8ef1-9fb06724f32c0'
    echo 'ordinary application'
    echo 'custom buildx_buildkit_shared0'
    ;;
  'image ls')
    # Unsorted on purpose: the newer image must win, not the first line.
    if [[ $TEST_PLAYWRIGHT_IMAGES == 1 ]]; then
      echo '2026-01-20 10:00:00 +0000 UTC|sha256:older'
      echo '2026-05-11 19:36:49 +0000 UTC|sha256:newer'
    fi
    ;;
  'container inspect') [[ $TEST_KEEPER == 1 ]] ;;
  'system prune') [[ $TEST_DOCKER_FAILURE == 0 ]] || exit 7 ;;
  'volume ls')
    echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
    echo buildx_buildkit_builder-3b983cec-60b1-41ab-8ef1-9fb06724f32c0_state
    echo application-data
    echo buildx_buildkit_shared0_state
    ;;
esac
SH
chmod +x "$test_directory/bin/"*
export PATH="$test_directory/bin:$PATH"

run_cleanup() {
  : > "$DOCKER_CALLS"
  bash -c '
    source "$CLEANUP_SCRIPT"
    acquire_cleanup_lock() { [[ $TEST_LOCK_BUSY == 0 ]]; }
    cleanup_runner "$1"
  ' bash "$1" > "$test_directory/output" 2>&1
}

assert_no_docker() {
  [[ ! -s "$DOCKER_CALLS" ]] || { cat "$DOCKER_CALLS"; exit 1; }
}

expect_refusal() {
  if run_cleanup "$1"; then
    echo 'Expected cleanup to refuse the operation.' >&2
    exit 1
  fi
  assert_no_docker
}

TEST_HOST=procharts-vm
expect_refusal --job-completed
TEST_HOST=procharts-ci
GITHUB_ACTIONS=false
expect_refusal --job-completed
GITHUB_ACTIONS=true
RUNNER_NAME=procharts-vm
expect_refusal --job-completed
RUNNER_NAME=procharts-ci
expect_refusal --unknown

TEST_WORKER=1
run_cleanup --idle
assert_no_docker
TEST_WORKER=0
TEST_LISTENER=1
run_cleanup --idle
assert_no_docker
TEST_LISTENER=0
TEST_LOCK_BUSY=1
expect_refusal --job-completed
expect_refusal --idle
TEST_LOCK_BUSY=0

# A synchronous completion hook runs inside Runner.Worker while the listener
# is alive. The separate idle entry point above must refuse the same state.
TEST_WORKER=1
TEST_LISTENER=1
run_cleanup --job-completed
cat > "$test_directory/expected" <<'EXPECTED'
ps --all --format {{.ID}} {{.Names}}
rm --force --volumes abandoned
image ls --no-trunc --format {{.CreatedAt}}|{{.ID}} mcr.microsoft.com/playwright
container inspect procharts-ci-keep-playwright
container rm --force procharts-ci-keep-playwright
container create --name procharts-ci-keep-playwright --label procharts-ci.keep sha256:newer true
system prune --all --force --filter label!=procharts-ci.keep
volume ls --filter dangling=true --format {{.Name}}
volume rm aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
volume rm buildx_buildkit_builder-3b983cec-60b1-41ab-8ef1-9fb06724f32c0_state
EXPECTED
diff -u "$test_directory/expected" "$DOCKER_CALLS"

TEST_WORKER=0
TEST_LISTENER=0
run_cleanup --idle
diff -u "$test_directory/expected" "$DOCKER_CALLS"

# Without a Playwright image, and without a keeper from an earlier run, nothing is held.
TEST_PLAYWRIGHT_IMAGES=0
TEST_KEEPER=0
run_cleanup --job-completed
cat > "$test_directory/expected-without-image" <<'EXPECTED'
ps --all --format {{.ID}} {{.Names}}
rm --force --volumes abandoned
image ls --no-trunc --format {{.CreatedAt}}|{{.ID}} mcr.microsoft.com/playwright
container inspect procharts-ci-keep-playwright
system prune --all --force --filter label!=procharts-ci.keep
volume ls --filter dangling=true --format {{.Name}}
volume rm aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
volume rm buildx_buildkit_builder-3b983cec-60b1-41ab-8ef1-9fb06724f32c0_state
EXPECTED
diff -u "$test_directory/expected-without-image" "$DOCKER_CALLS"
TEST_PLAYWRIGHT_IMAGES=1
TEST_KEEPER=1

TEST_DOCKER_FAILURE=1
if run_cleanup --job-completed; then
  echo 'A failed Docker prune must fail the hook visibly.' >&2
  exit 1
fi
if grep -q '^volume ' "$DOCKER_CALLS"; then
  echo 'Cleanup continued after Docker failed.' >&2
  exit 1
fi

fail() {
  echo "$*" >&2
  exit 1
}

# The runner unit's drop-ins, read from exactly what the installer writes.
installer="$repository_root/infra/github-runner/install-cleanup.sh"
restart_dropin="$repository_root/infra/github-runner/30-restart.conf"
cleanup_dropin="$(awk '/20-ci-cleanup\.conf <</ { found = 1; next } found && /^UNIT$/ { exit } found' "$installer")"

expect_restart_setting() {
  local actual
  # systemd applies the last assignment of a key.
  actual="$(sed -n "s/^$1=//p" "$restart_dropin" | tail -n 1)"
  [[ $actual == "$2" ]] || fail "30-restart.conf: expected $1=$2, found '$actual'."
}
expect_restart_setting OOMPolicy continue
expect_restart_setting Restart on-failure
expect_restart_setting RestartSec 30s

# An empty ExecStartPre= in a later drop-in would reset the startup cleanup.
! grep -q '^ExecStartPre' "$restart_dropin" || fail '30-restart.conf must not set ExecStartPre.'
grep -Fxq 'ExecStartPre=/usr/bin/timeout --kill-after=10s 180s /usr/local/lib/procharts-ci/cleanup.sh --idle' \
  <<< "$cleanup_dropin" || fail '20-ci-cleanup.conf lost its startup cleanup.'

# Each restart reruns that cleanup, so the start timeout must outlast its hard limit.
[[ $cleanup_dropin =~ --kill-after=([0-9]+)s\ ([0-9]+)s ]] || fail 'Cannot read the cleanup time limit.'
cleanup_limit=$((BASH_REMATCH[1] + BASH_REMATCH[2]))
start_timeout="$(sed -n 's/^TimeoutStartSec=//p' "$restart_dropin" | tail -n 1)"
[[ $start_timeout =~ ^([0-9]+)s$ ]] && ((BASH_REMATCH[1] > cleanup_limit)) ||
  fail "TimeoutStartSec='$start_timeout' does not outlast the ${cleanup_limit}s cleanup."

grep -Fq 'install -m 0644 "$script_directory/30-restart.conf" /etc/systemd/system/"$runner_service".d/' "$installer" ||
  fail 'install-cleanup.sh does not install 30-restart.conf.'
grep -Fq '/etc/systemd/system/"$runner_service".d/30-restart.conf' "$installer" ||
  fail 'install-cleanup.sh does not back up 30-restart.conf.'

if command -v systemd-analyze >/dev/null; then
  unit_directory="$test_directory/units"
  # A name of its own, so drop-ins installed on the CI host itself are never read.
  fixture_unit=procharts-ci-runner-fixture.service
  mkdir -p "$unit_directory/$fixture_unit.d"
  # The generated unit's shape, with an ExecStart that exists on this machine.
  printf '[Service]\nExecStart=/bin/true\nKillMode=process\n' > "$unit_directory/$fixture_unit"
  printf '%s\n' "$cleanup_dropin" > "$unit_directory/$fixture_unit.d/20-ci-cleanup.conf"
  cp "$restart_dropin" "$unit_directory/$fixture_unit.d/"
  # verify exits 0 after ignoring an unknown key or a bad value, so any output fails. Newer
  # systemd (ubuntu-26.04) also warns about the host's own units it loads as dependencies,
  # naming their files; only a line naming another file is let through.
  if ! verify_output="$(systemd-analyze verify --man=no "$unit_directory/$fixture_unit" 2>&1)" ||
    [[ -n $(awk -v dir="$unit_directory/" 'index($0, "/") != 1 || index($0, dir) == 1' <<<"$verify_output") ]]; then
    fail "systemd-analyze rejected the drop-ins: $verify_output"
  fi
else
  echo 'SKIP: systemd-analyze is unavailable, so systemd did not parse the drop-ins.'
fi

bash -n "$repository_root/infra/github-runner/cleanup.sh"
bash -n "$repository_root/infra/github-runner/job-completed.sh"
bash -n "$repository_root/infra/github-runner/install-cleanup.sh"
echo 'PASS: production/context guards, worker/listener exclusion, lock contention, local Docker enforcement, scoped deletion, newest Playwright image kept, Docker failure, restart drop-in, shell syntax.'
