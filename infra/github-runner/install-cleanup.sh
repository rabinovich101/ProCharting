#!/usr/bin/env bash
set -euo pipefail

[[ $EUID == 0 && $(hostname) == procharts-ci ]] || {
  echo 'Run as root on procharts-ci only.' >&2
  exit 1
}

script_directory="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
runner_service=actions.runner.rabinovich101-ProCharting.procharts-ci.service
runner_environment=/opt/actions-runner/.env
backup_directory="/var/backups/procharts-ci-cleanup/$(date -u +%Y%m%dT%H%M%SZ)"

for command_name in docker flock timeout python3; do
  command -v "$command_name" >/dev/null
done
id gha >/dev/null
[[ -f "$runner_environment" ]]

if pgrep -x Runner.Worker >/dev/null; then
  echo 'A CI job is active; install after it finishes.' >&2
  exit 1
fi
systemctl stop "$runner_service"
if pgrep -x Runner.Worker >/dev/null; then
  echo 'A CI job started during shutdown; wait for it before installing.' >&2
  exit 1
fi

install -d -m 0700 "$backup_directory"
for existing_file in \
  "$runner_environment" \
  /etc/systemd/system/procharts-ci-cleanup.service \
  /etc/systemd/system/procharts-ci-cleanup.timer \
  /etc/systemd/system/"$runner_service".d/20-ci-cleanup.conf \
  /etc/systemd/system/"$runner_service".d/30-restart.conf \
  /usr/local/sbin/procharts-ci-cleanup; do
  if [[ -f "$existing_file" ]]; then
    cp --parents --preserve=all "$existing_file" "$backup_directory/"
  fi
done
if [[ -d /usr/local/lib/procharts-ci ]]; then
  cp -a /usr/local/lib/procharts-ci "$backup_directory/scripts"
fi

install -d -m 0755 /usr/local/lib/procharts-ci
install -m 0755 "$script_directory/cleanup.sh" "$script_directory/job-completed.sh" /usr/local/lib/procharts-ci/
install -d -o gha -g gha -m 0750 /var/lib/procharts-ci

python3 - "$runner_environment" <<'PY'
from pathlib import Path
import sys

environment = Path(sys.argv[1])
hook_key = 'ACTIONS_RUNNER_HOOK_JOB_COMPLETED='
lines = [line for line in environment.read_text().splitlines() if not line.startswith(hook_key)]
lines.append(hook_key + '/usr/local/lib/procharts-ci/job-completed.sh')
environment.write_text('\n'.join(lines) + '\n')
PY

cat > /etc/systemd/system/procharts-ci-cleanup.service <<'UNIT'
[Unit]
Description=Clean ProCharts CI Docker state while the runner is stopped
After=docker.service
ConditionPathExists=/opt/actions-runner

[Service]
Type=oneshot
User=gha
Group=gha
ExecStart=/usr/local/lib/procharts-ci/cleanup.sh --idle
TimeoutStartSec=180
UNIT

cat > /etc/systemd/system/procharts-ci-cleanup.timer <<'UNIT'
[Unit]
Description=Retry cleanup if the ProCharts CI runner is stopped

[Timer]
OnCalendar=*-*-* 03:30:00
RandomizedDelaySec=30m
Persistent=true

[Install]
WantedBy=timers.target
UNIT

install -d -m 0755 /etc/systemd/system/"$runner_service".d
cat > /etc/systemd/system/"$runner_service".d/20-ci-cleanup.conf <<'UNIT'
[Unit]
After=docker.service
Wants=docker.service

[Service]
ExecStartPre=/usr/bin/timeout --kill-after=10s 180s /usr/local/lib/procharts-ci/cleanup.sh --idle
UNIT
install -m 0644 "$script_directory/30-restart.conf" /etc/systemd/system/"$runner_service".d/

systemctl daemon-reload
systemctl enable --now procharts-ci-cleanup.timer
systemctl start "$runner_service"
systemctl is-active "$runner_service"
systemctl show "$runner_service" -p OOMPolicy -p Restart -p RestartUSec -p TimeoutStartUSec
echo "Cleanup installed. Previous configuration: $backup_directory"
