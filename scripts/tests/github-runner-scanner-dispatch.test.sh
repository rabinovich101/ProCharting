#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
runner_directory="$repository_root/infra/github-runner"
test_directory="$(mktemp -d)"
trap 'rm -rf -- "$test_directory"' EXIT
mkdir "$test_directory/bin" "$test_directory/credentials"

export DISPATCH_SCRIPT="$runner_directory/scanner-dispatch.sh"
export CURL_ARGUMENTS="$test_directory/curl-arguments" CURL_STDIN="$test_directory/curl-stdin"
export TEST_CURL_STATUS=0
token=github_pat_11FIXTURE0123456789_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWX

cat > "$test_directory/bin/curl" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$@" > "$CURL_ARGUMENTS"
cat > "$CURL_STDIN"
exit "$TEST_CURL_STATUS"
SH
chmod +x "$test_directory/bin/curl"
export PATH="$test_directory/bin:$PATH"

fail() {
  echo "$*" >&2
  exit 1
}

run_dispatch() {
  rm -f -- "$CURL_ARGUMENTS" "$CURL_STDIN"
  bash "$DISPATCH_SCRIPT" "$@" > "$test_directory/output" 2>&1
}

expect_refusal() {
  local reason="$1"
  shift
  if run_dispatch "$@"; then
    fail "Expected the dispatch to refuse: $reason"
  fi
  [[ ! -e $CURL_ARGUMENTS ]] || fail "curl ran although $reason"
}

# Outside its systemd service there is no credential, so nothing reaches GitHub.
unset CREDENTIALS_DIRECTORY
expect_refusal 'CREDENTIALS_DIRECTORY is unset'
export CREDENTIALS_DIRECTORY="$test_directory/credentials"
expect_refusal 'the credential file is missing'
: > "$CREDENTIALS_DIRECTORY/github-token"
expect_refusal 'the credential file is empty'
printf '%s\nX-Injected: 1\n' "$token" > "$CREDENTIALS_DIRECTORY/github-token"
expect_refusal 'the credential holds a second line'
printf '%s extra\n' "$token" > "$CREDENTIALS_DIRECTORY/github-token"
expect_refusal 'the credential holds a space'

# install -m 0600 /dev/stdin keeps the newline typed after the token.
printf '%s\n' "$token" > "$CREDENTIALS_DIRECTORY/github-token"
run_dispatch || fail "The dispatch failed: $(<"$test_directory/output")"
cat > "$test_directory/expected-arguments" <<'EXPECTED'
--silent
--show-error
--fail-with-body
--max-time
30
--proto
=https
--header
@-
--header
Accept: application/vnd.github+json
--header
X-GitHub-Api-Version: 2022-11-28
--header
Content-Type: application/json
--data
{"ref":"main"}
https://api.github.com/repos/rabinovich101/ProCharting/actions/workflows/scanner-availability.yml/dispatches
EXPECTED
diff -u "$test_directory/expected-arguments" "$CURL_ARGUMENTS"
[[ $(<"$CURL_STDIN") == "Authorization: Bearer $token" ]] || fail 'The token header did not come from stdin.'
! grep -Fq "$token" "$CURL_ARGUMENTS" || fail 'The token appeared in curl arguments.'
grep -Fxq 'Dispatched scanner-availability.yml on main.' "$test_directory/output" ||
  fail 'A successful dispatch logged nothing.'

# The daily-tail service names its workflow; only the two installed workflows are accepted.
run_dispatch market-data-daily-tail.yml || fail "The daily-tail dispatch failed: $(<"$test_directory/output")"
sed '$s|scanner-availability.yml|market-data-daily-tail.yml|' "$test_directory/expected-arguments" > "$test_directory/expected-daily-tail-arguments"
diff -u "$test_directory/expected-daily-tail-arguments" "$CURL_ARGUMENTS"
grep -Fxq 'Dispatched market-data-daily-tail.yml on main.' "$test_directory/output" ||
  fail 'A successful daily-tail dispatch logged nothing.'
expect_refusal 'the workflow is not one of the two installed ones' deploy-vm.yml
expect_refusal 'the workflow name carries a path' '../scanner-availability.yml'

# A 401 or 403 must fail the service, so systemctl --failed shows an expired token.
TEST_CURL_STATUS=22
if run_dispatch; then
  fail 'A failed request must fail the dispatch.'
fi
! grep -q '^Dispatched' "$test_directory/output" || fail 'A failed request was logged as dispatched.'
TEST_CURL_STATUS=0

installer="$runner_directory/install-scanner-dispatch.sh"
service="$runner_directory/procharts-ci-scanner-dispatch.service"
timer="$runner_directory/procharts-ci-scanner-dispatch.timer"
workflow="$repository_root/.github/workflows/scanner-availability.yml"

daily_service="$runner_directory/procharts-ci-daily-tail-dispatch.service"
daily_timer="$runner_directory/procharts-ci-daily-tail-dispatch.timer"
daily_workflow="$repository_root/.github/workflows/market-data-daily-tail.yml"

unit_setting() {
  # systemd applies the last assignment of a key.
  sed -n "s/^$2=//p" "$1" | tail -n 1
}
expect_setting() {
  local actual
  actual="$(unit_setting "$1" "$2")"
  [[ $actual == "$3" ]] || fail "$(basename "$1"): expected $2=$3, found '$actual'."
}

# The timer keeps the minutes of the schedule it stands in for.
grep -Fxq "    - cron: '3-58/5 * * * *'" "$workflow" || fail 'scanner-availability.yml changed its cron.'
expect_setting "$timer" OnCalendar '*:03/5'
expect_setting "$timer" AccuracySec 1s
expect_setting "$timer" Persistent false
grep -Fxq 'WantedBy=timers.target' "$timer" || fail 'The timer is not enabled by timers.target.'

# The daily-tail timer keeps its schedule's time, and a tick missed while VM 104 was off is sent
# at boot; the workflow's session guard decides whether that late dispatch refreshes anything.
grep -Fxq "    - cron: '30 21 * * 1-5'" "$daily_workflow" || fail 'market-data-daily-tail.yml changed its cron.'
expect_setting "$daily_timer" OnCalendar 'Mon..Fri *-*-* 21:30:00 UTC'
expect_setting "$daily_timer" AccuracySec 1s
expect_setting "$daily_timer" Persistent true
grep -Fxq 'WantedBy=timers.target' "$daily_timer" || fail 'The daily-tail timer is not enabled by timers.target.'

# The token reaches only a throwaway account, through a credential the installer checks.
token_file="$(sed -n 's/^token_file=//p' "$installer")"
[[ $token_file == /etc/procharts-ci/scanner-dispatch.token ]] || fail "Unexpected token path '$token_file'."
expect_setting "$service" LoadCredential "github-token:$token_file"
expect_setting "$service" DynamicUser yes
expect_setting "$service" Type oneshot
! grep -Eq '^(User|Group|Environment|EnvironmentFile)=' "$service" ||
  fail 'The service must run as its dynamic user, without a token in its environment.'
expect_setting "$daily_service" LoadCredential "github-token:$token_file"
expect_setting "$daily_service" DynamicUser yes
expect_setting "$daily_service" Type oneshot
! grep -Eq '^(User|Group|Environment|EnvironmentFile)=' "$daily_service" ||
  fail 'The daily-tail service must run as its dynamic user, without a token in its environment.'
! grep -Eq 'github_pat_[A-Za-z0-9_]{20}|ghp_[A-Za-z0-9]{20}' "$service" "$timer" "$daily_service" "$daily_timer" "$installer" "$DISPATCH_SCRIPT" ||
  fail 'A token literal is committed.'

# The service runs exactly what the installer installs.
expect_setting "$service" ExecStart /usr/local/lib/procharts-ci/scanner-dispatch.sh
grep -Fq 'install -m 0755 "$script_directory/scanner-dispatch.sh" /usr/local/lib/procharts-ci/' "$installer" ||
  fail 'install-scanner-dispatch.sh does not install scanner-dispatch.sh.'
expect_setting "$daily_service" ExecStart '/usr/local/lib/procharts-ci/scanner-dispatch.sh market-data-daily-tail.yml'
for unit_name in procharts-ci-scanner-dispatch.service procharts-ci-scanner-dispatch.timer \
  procharts-ci-daily-tail-dispatch.service procharts-ci-daily-tail-dispatch.timer; do
  grep -Fq "\"\$script_directory/$unit_name\"" "$installer" || fail "install-scanner-dispatch.sh does not install $unit_name."
done
grep -Fxq '[[ $EUID == 0 && $(hostname) == procharts-ci ]] || {' "$installer" ||
  fail 'install-scanner-dispatch.sh lost its root and hostname guard.'
grep -Fq "stat -c '%u %a' \"\$token_file\") != '0 600'" "$installer" ||
  fail 'install-scanner-dispatch.sh does not refuse a token file other users can read.'
! grep -q 'actions.runner' "$installer" || fail 'install-scanner-dispatch.sh must not touch the runner service.'
grep -Fxq 'systemctl enable --now procharts-ci-scanner-dispatch.timer procharts-ci-daily-tail-dispatch.timer' "$installer" ||
  fail 'install-scanner-dispatch.sh does not enable both timers.'
# Starting the daily-tail service at install time would start a 2.5 h refresh on VM 102.
! grep -Eq 'systemctl (re)?start procharts-ci-daily-tail-dispatch' "$installer" ||
  fail 'install-scanner-dispatch.sh must not dispatch the daily tail.'

if command -v systemd-analyze >/dev/null; then
  unit_directory="$test_directory/units"
  # Names of their own, so units installed on the CI host itself are never read.
  fixture_name=procharts-ci-scanner-dispatch-fixture
  mkdir "$unit_directory"
  # An ExecStart that exists on this machine; verify fails on a missing executable.
  sed 's|^ExecStart=.*|ExecStart=/bin/true|' "$service" > "$unit_directory/$fixture_name.service"
  cp "$timer" "$unit_directory/$fixture_name.timer"
  sed 's|^ExecStart=.*|ExecStart=/bin/true|' "$daily_service" > "$unit_directory/$fixture_name-daily.service"
  cp "$daily_timer" "$unit_directory/$fixture_name-daily.timer"
  # verify exits 0 after ignoring an unknown key or a bad value, so any output fails. Newer
  # systemd (ubuntu-26.04) also warns about the host's own units it loads as dependencies,
  # naming their files; only a line naming another file is let through.
  if ! verify_output="$(systemd-analyze verify --man=no \
    "$unit_directory/$fixture_name.service" "$unit_directory/$fixture_name.timer" \
    "$unit_directory/$fixture_name-daily.service" "$unit_directory/$fixture_name-daily.timer" 2>&1)" ||
    [[ -n $(awk -v dir="$unit_directory/" 'index($0, "/") != 1 || index($0, dir) == 1' <<<"$verify_output") ]]; then
    fail "systemd-analyze rejected the units: $verify_output"
  fi
else
  echo 'SKIP: systemd-analyze is unavailable, so systemd did not parse the units.'
fi

bash -n "$DISPATCH_SCRIPT"
bash -n "$installer"
echo 'PASS: credential guards, token on stdin only, dispatch requests for both workflows, workflow allowlist, request failure, both timer cadences, credential delivery, installer paths and guards, shell syntax.'
