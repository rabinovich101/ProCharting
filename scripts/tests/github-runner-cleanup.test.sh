#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
test_directory="$(mktemp -d)"
trap 'rm -rf -- "$test_directory"' EXIT
mkdir "$test_directory/bin"

export CLEANUP_SCRIPT="$repository_root/infra/github-runner/cleanup.sh"
export DOCKER_CALLS="$test_directory/docker-calls"
export TEST_HOST=procharts-ci TEST_WORKER=0 TEST_LISTENER=0 TEST_LOCK_BUSY=0 TEST_DOCKER_FAILURE=0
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
system prune --all --force
volume ls --filter dangling=true --format {{.Name}}
volume rm aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
volume rm buildx_buildkit_builder-3b983cec-60b1-41ab-8ef1-9fb06724f32c0_state
EXPECTED
diff -u "$test_directory/expected" "$DOCKER_CALLS"

TEST_WORKER=0
TEST_LISTENER=0
run_cleanup --idle
diff -u "$test_directory/expected" "$DOCKER_CALLS"

TEST_DOCKER_FAILURE=1
if run_cleanup --job-completed; then
  echo 'A failed Docker prune must fail the hook visibly.' >&2
  exit 1
fi
if grep -q '^volume ' "$DOCKER_CALLS"; then
  echo 'Cleanup continued after Docker failed.' >&2
  exit 1
fi

bash -n "$repository_root/infra/github-runner/cleanup.sh"
bash -n "$repository_root/infra/github-runner/job-completed.sh"
bash -n "$repository_root/infra/github-runner/install-cleanup.sh"
echo 'PASS: production/context guards, worker/listener exclusion, lock contention, local Docker enforcement, scoped deletion, Docker failure, shell syntax.'
