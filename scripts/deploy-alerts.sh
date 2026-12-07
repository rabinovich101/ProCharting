#!/usr/bin/env bash
set -euo pipefail

# Deploys services/alerts, which evaluates chart alerts with email on and sends their emails.
# Optional: scripts/deploy-vm.sh reports a failure here and carries on, so alerts email can
# never block or roll back a release. Its secrets (ALERTS_RESEND_API_KEY,
# ALERTS_UNSUBSCRIBE_SECRET, ALERTS_FROM_EMAIL) come from app.env, which the caller has
# exported; without them the service evaluates and records triggers but sends nothing.

case "${PROCHARTS_ALERTS_DEPLOY:-auto}" in
  false | 0 | no | off)
    echo "Skipping alerts deployment (PROCHARTS_ALERTS_DEPLOY=${PROCHARTS_ALERTS_DEPLOY})."
    exit 0
    ;;
esac

root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
compose_file="$root_dir/services/alerts/docker-compose.yml"
runtime_dir="${PROCHARTING_SUPABASE_RUNTIME_DIR:-/home/ooo/procharts-supabase/runtime}"
image_repo="${PROCHARTS_ALERTS_IMAGE_REPO:-${PROCHARTS_IMAGE_NAMESPACE:-ghcr.io/rabinovich101}/procharting-alerts}"
image="${image_repo}:${PROCHARTS_IMAGE_TAG:?release tag is required}"
port="${PROCHARTS_ALERTS_PORT:-8097}"
pull_attempts="${PROCHARTS_ALERTS_PULL_ATTEMPTS:-3}"
health_attempts="${PROCHARTS_ALERTS_HEALTH_ATTEMPTS:-15}"
retry_delay_seconds="${PROCHARTS_ALERTS_RETRY_DELAY_SECONDS:-5}"

if [[ ! -f "$runtime_dir/.env" ]]; then
  echo "ERROR: alerts needs the Supabase runtime at $runtime_dir for its database password." >&2
  exit 1
fi

alerts_compose() {
  ALERTS_IMAGE="$image" ALERTS_PORT="$port" docker compose \
    --env-file "$runtime_dir/.env" \
    -f "$compose_file" \
    "$@"
}

dump_diagnostics() {
  echo "--- alerts compose ps ---" >&2
  alerts_compose ps >&2 || true
  echo "--- alerts logs ---" >&2
  alerts_compose logs --tail=120 alerts >&2 || true
}

echo "Deploying alerts service ${image} (port ${port})..."
pulled=0
for ((attempt = 1; attempt <= pull_attempts; attempt += 1)); do
  if alerts_compose pull; then
    pulled=1
    break
  fi
  echo "Alerts image pull attempt ${attempt}/${pull_attempts} failed." >&2
  if ((attempt < pull_attempts)); then sleep "$retry_delay_seconds"; fi
done
if [[ "$pulled" != 1 ]]; then
  # A release older than the service has no alerts image; the running container is left as is.
  echo "ERROR: alerts image pull failed; the running alerts container, if any, is unchanged." >&2
  exit 1
fi

if ! alerts_compose up -d --no-build --pull never --wait; then
  echo "ERROR: alerts Compose start failed." >&2
  dump_diagnostics
  exit 1
fi

for ((attempt = 1; attempt <= health_attempts; attempt += 1)); do
  if curl --fail --silent --show-error --max-time 3 "http://127.0.0.1:${port}/health" >/dev/null; then
    echo "Alerts service healthy at http://127.0.0.1:${port}/"
    exit 0
  fi
  sleep 2
done
echo "ERROR: alerts service failed readiness." >&2
dump_diagnostics
exit 1
