#!/usr/bin/env bash
set -euo pipefail

[[ $EUID == 0 && $(hostname) == procharts-ci ]] || {
  echo 'Run as root on procharts-ci only.' >&2
  exit 1
}

script_directory="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
token_file=/etc/procharts-ci/scanner-dispatch.token

command -v curl >/dev/null
# The token is written by hand (README.md, "Workflow dispatch timers"), never passed to
# this script, so it stays out of shell history and the repository.
if [[ ! -s $token_file || $(stat -c '%u %a' "$token_file") != '0 600' ]]; then
  echo "Write the dispatch token to $token_file first (owner root, mode 0600)." >&2
  exit 1
fi

install -d -m 0755 /usr/local/lib/procharts-ci
install -m 0755 "$script_directory/scanner-dispatch.sh" /usr/local/lib/procharts-ci/
install -m 0644 \
  "$script_directory/procharts-ci-scanner-dispatch.service" \
  "$script_directory/procharts-ci-scanner-dispatch.timer" \
  "$script_directory/procharts-ci-daily-tail-dispatch.service" \
  "$script_directory/procharts-ci-daily-tail-dispatch.timer" \
  /etc/systemd/system/

systemctl daemon-reload
# One scanner dispatch now proves the token before the timers take over. The daily tail is not
# dispatched here: that would start its 2.5 h refresh at install time.
systemctl start procharts-ci-scanner-dispatch.service
systemctl enable --now procharts-ci-scanner-dispatch.timer procharts-ci-daily-tail-dispatch.timer
systemctl list-timers procharts-ci-scanner-dispatch.timer procharts-ci-daily-tail-dispatch.timer
echo 'Scanner and daily-tail dispatch installed.'
