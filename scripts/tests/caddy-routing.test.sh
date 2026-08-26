#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CADDY_IMAGE='caddy:2.11.4@sha256:df7f1c2fb114453b951de51a98efc010db1655a92c2e86be6706714e2417a78d'
TEST_ROOT="$(mktemp -d)"
CONTAINER_NAME="procharts-caddy-routing-$$-${RANDOM}"
CONTAINER_ID=""

cleanup() {
  if [[ -n "$CONTAINER_ID" ]]; then
    docker rm -f "$CONTAINER_ID" >/dev/null 2>&1 || true
  fi
  rm -rf "$TEST_ROOT"
}
trap cleanup EXIT
trap 'cleanup; exit 130' INT TERM

sed 's/__ACTIVE_PORT__/3001/g' "$REPO_ROOT/infra/proxy/Caddyfile.tmpl" > "$TEST_ROOT/Caddyfile"

# The adapter output is the authoritative semantic form: exact loopback
# listener, no Host matcher, and the expected release-slot upstream.
docker run --rm \
  -v "$TEST_ROOT:/work:ro" \
  "$CADDY_IMAGE" \
  caddy adapt --config /work/Caddyfile --adapter caddyfile \
  > "$TEST_ROOT/adapted.json"
node - "$TEST_ROOT/adapted.json" <<'NODE'
const fs = require("node:fs");

const config = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const server = config.apps?.http?.servers?.srv0;
if (JSON.stringify(server?.listen) !== JSON.stringify(["127.0.0.1:3000"])) {
  throw new Error(`unexpected Caddy listeners: ${JSON.stringify(server?.listen)}`);
}
if ((server?.routes ?? []).some((route) => Object.hasOwn(route, "match"))) {
  throw new Error("the public route unexpectedly contains a request matcher");
}

const dials = [];
const visit = (value) => {
  if (Array.isArray(value)) return value.forEach(visit);
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (key === "dial") dials.push(child);
    visit(child);
  }
};
visit(server?.routes);
if (JSON.stringify(dials) !== JSON.stringify(["127.0.0.1:3001"])) {
  throw new Error(`unexpected Caddy upstreams: ${JSON.stringify(dials)}`);
}
NODE

# Exercise the real server as well as its adapter. The marker backend shares
# the container's loopback namespace with Caddy, exactly like the VM slots.
CONTAINER_ID="$(docker run -d --name "$CONTAINER_NAME" \
  -v "$TEST_ROOT:/work:ro" \
  --entrypoint /bin/sh \
  "$CADDY_IMAGE" \
  -eu -c '
    mkdir -p /var/log/caddy /tmp/backend
    printf "caddy-routing-marker\n" > /tmp/backend/index.html
    caddy file-server --root /tmp/backend --listen 127.0.0.1:3001 >/tmp/backend.log 2>&1 &
    exec caddy run --config /work/Caddyfile --adapter caddyfile
  ')"

probe_host() {
  docker exec "$CONTAINER_ID" \
    wget -Y off -qO- --timeout=3 --header "Host: $1" http://127.0.0.1:3000/
}

ready=0
for _attempt in {1..20}; do
  if [[ "$(probe_host procharts.thefiscalwire.com 2>/dev/null || true)" == caddy-routing-marker ]]; then
    ready=1
    break
  fi
  sleep 0.25
done
if ((ready == 0)); then
  docker logs "$CONTAINER_ID" >&2 || true
  echo "Caddy never served the production Host through its loopback listener." >&2
  exit 1
fi

[[ "$(probe_host arbitrary.example.test)" == caddy-routing-marker ]]
[[ "$(probe_host 127.0.0.1)" == caddy-routing-marker ]]

# `bind 127.0.0.1` must reject the same request through the container's bridge
# address; otherwise the VM listener could escape loopback.
if docker exec "$CONTAINER_ID" /bin/sh -eu -c '
  container_ip="$(hostname -i | awk "{print \$1}")"
  wget -Y off -qO- --timeout=2 "http://${container_ip}:3000/" >/dev/null 2>&1
'; then
  echo "Caddy unexpectedly accepted traffic on its non-loopback interface." >&2
  exit 1
fi

echo "Caddy public-Host routing contract passed."
