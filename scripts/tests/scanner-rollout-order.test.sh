#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REAL_KUBECTL="$(command -v kubectl)"
RENDER_DIR="$(mktemp -d)"
trap 'rm -rf "$RENDER_DIR"' EXIT
NAMESPACE=procharting
MANIFEST="$RENDER_DIR/manifest.yaml"
APPLYSET_ARGS=(--prune --applyset=configmaps/procharting-release)
CALLS="$RENDER_DIR/calls"

cat > "$RENDER_DIR/kustomization.yaml" <<'YAML'
resources:
  - manifest.yaml
YAML
for name in scanner scanner-worker redis; do
  printf '%s\n' '---' 'apiVersion: apps/v1' 'kind: Deployment' 'metadata:' "  name: $name"
done > "$MANIFEST"

# Exercise the production rollout function with real Kustomize rendering and a recording cluster.
sed -n '/^apply_scanner_readers_first() {$/,/^}$/p' "$ROOT_DIR/scripts/deploy-kubernetes.sh" \
  > "$RENDER_DIR/rollout.sh"
source "$RENDER_DIR/rollout.sh"
kubectl() {
  if [[ "$1" == kustomize ]]; then
    "$REAL_KUBECTL" "$@"
  elif [[ "$*" == *' rollout status deployment/scanner '* ]]; then
    printf '%s\n' ready >> "$CALLS"
    [[ "${FAIL_READERS:-0}" == 0 ]]
  elif [[ "$*" == *' apply '* ]]; then
    local file="${!#}"
    if grep -q 'name: scanner-worker$' "$file"; then
      [[ "$*" == *' --prune '* ]] || return 1
      printf '%s\n' worker >> "$CALLS"
    else
      [[ "$*" != *'--prune'* && "$*" != *'--applyset='* ]] || return 1
      grep -q 'name: scanner$' "$file" || return 1
      grep -q 'name: redis$' "$file" || return 1
      printf '%s\n' readers >> "$CALLS"
    fi
  else
    return 2
  fi
}

apply_scanner_readers_first
[[ "$(cat "$CALLS")" == $'readers\nready\nworker' ]]
: > "$CALLS"
if FAIL_READERS=1 apply_scanner_readers_first; then
  echo 'A failed reader rollout must prevent the worker release.' >&2
  exit 1
fi
[[ "$(cat "$CALLS")" == $'readers\nready' ]]
echo 'PASS: scanner readers finish before worker apply; reader failure preserves the old worker.'
