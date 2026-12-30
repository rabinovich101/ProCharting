#!/usr/bin/env bash
# Installs or updates the release agent on VM 102. Run as root from a copy of the repository:
#
#   sudo bash infra/release-agent/install-release-agent.sh
#
# It starts nothing. Enabling the timer is a separate step (README.md).
set -euo pipefail

root_directory="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
library=/usr/local/lib/procharts-release

[[ $EUID == 0 ]] || {
  echo 'Run as root.' >&2
  exit 1
}
# Only the production VM has both.
[[ -f /etc/procharts/app.env && -d /home/ooo/procharts-supabase/runtime ]] || {
  echo 'Run this on VM 102: the production environment file or the Supabase runtime is missing.' >&2
  exit 1
}
for tool in bash caddy curl docker flock git node python3 timeout; do
  runuser -u ooo -- bash -c 'command -v "$1" >/dev/null' bash "$tool" || {
    echo "The user ooo cannot run $tool." >&2
    exit 1
  }
done

# The agent imports the two scripts by relative path, so the copy keeps the repository's layout.
# Root owns it: a release cannot change the agent that installs releases.
install -d -m 0755 "$library/infra/release-agent" "$library/scripts"
install -m 0644 "$root_directory/infra/release-agent/release-agent.mjs" "$library/infra/release-agent/"
install -m 0644 "$root_directory/scripts/market-data-daily-tail-guard.mjs" \
  "$root_directory/scripts/report-observability.mjs" "$library/scripts/"
install -m 0755 /dev/stdin /usr/local/bin/procharts-release <<'SH'
#!/bin/sh
exec node /usr/local/lib/procharts-release/infra/release-agent/release-agent.mjs "$@"
SH
install -d -m 0700 -o ooo -g ooo /home/ooo/procharts-release /home/ooo/procharts-release/docker
# The agent uses its own Docker configuration, which must still find the Compose plugin.
runuser -u ooo -- env DOCKER_CONFIG=/home/ooo/procharts-release/docker docker compose version || {
  echo 'Docker Compose is installed only for the user ooo; install it for the whole system.' >&2
  exit 1
}
install -m 0644 "$root_directory/infra/release-agent/procharts-release.service" \
  "$root_directory/infra/release-agent/procharts-release.timer" /etc/systemd/system/
systemctl daemon-reload

echo 'Installed. The timer is not changed:'
systemctl is-enabled procharts-release.timer || true
