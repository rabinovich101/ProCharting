#!/usr/bin/env bash
# Return production to the previously released image.
#
# Rollback deliberately reuses the deploy path rather than reimplementing it, so
# the cutover it performs is the same health-gated one that every deploy
# exercises — a rollback is never the first time this code runs.
#
#   scripts/rollback-vm.sh              # back to PREVIOUS_TAG in the state file
#   scripts/rollback-vm.sh sha-abc123   # back to an explicit tag
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STATE_FILE="${PROCHARTS_STATE_FILE:-$HOME/.procharts/release}"

target_tag="${1:-}"

if [[ -z "$target_tag" ]]; then
  if [[ ! -f "$STATE_FILE" ]]; then
    echo "No release state at $STATE_FILE. Pass a tag explicitly:" >&2
    echo "  scripts/rollback-vm.sh sha-<commit>" >&2
    exit 1
  fi
  # shellcheck disable=SC1090
  source "$STATE_FILE"
  target_tag="${PREVIOUS_TAG:-}"
fi

if [[ -z "$target_tag" ]]; then
  echo "No previous release recorded in $STATE_FILE — this may be the first release." >&2
  echo "Pass a tag explicitly: scripts/rollback-vm.sh sha-<commit>" >&2
  exit 1
fi

echo "Rolling back to ${target_tag}..."
PROCHARTS_IMAGE_TAG="$target_tag" \
  PROCHARTS_SUPABASE_MIGRATIONS="${PROCHARTS_SUPABASE_MIGRATIONS:-false}" \
  bash "$ROOT_DIR/scripts/deploy-vm.sh"
