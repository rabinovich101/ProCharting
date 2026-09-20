#!/usr/bin/env bash
set -euo pipefail

# GitHub does not impose a hook timeout. Keep a stuck Docker daemon from
# blocking every later job indefinitely, and surface failures in the job log.
exec timeout --kill-after=10s 180s /usr/local/lib/procharts-ci/cleanup.sh --job-completed
