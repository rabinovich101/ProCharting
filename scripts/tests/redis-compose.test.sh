#!/usr/bin/env bash
# The VM Redis is parsed by the real Docker Compose, so a malformed edit to infra/redis fails here
# rather than on VM 102, where a recreate that never turns healthy leaves the live slot's admission
# failing closed. It must stay the VM twin of the Kubernetes Redis: same image, same eviction
# contract, never published on the host.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="$ROOT_DIR/infra/redis/docker-compose.yml"
KUBERNETES_REDIS="$ROOT_DIR/infra/kubernetes/base/redis.yaml"

command -v docker >/dev/null 2>&1 || {
  echo "docker is required." >&2
  exit 1
}
command -v python3 >/dev/null 2>&1 || {
  echo "python3 is required." >&2
  exit 1
}
docker compose version >/dev/null 2>&1 || {
  echo "Docker Compose v2 is required." >&2
  exit 1
}

kubernetes_image="$(
  sed -nE 's/^[[:space:]]+image:[[:space:]]+(redis@sha256:[0-9a-f]{64})$/\1/p' "$KUBERNETES_REDIS"
)"

docker compose -f "$COMPOSE_FILE" config --format json |
  KUBERNETES_IMAGE="$kubernetes_image" python3 -c '
import json, os, sys

document = json.load(sys.stdin)
if document.get("name") != "redis":
    raise SystemExit("the observability collector allowlists the Compose project name redis")
services = document["services"]
if list(services) != ["redis"]:
    raise SystemExit("infra/redis must define exactly the redis service the app resolves")
redis = services["redis"]
command = redis.get("command") or []

def flag(name):
    return command[command.index(name) + 1] if name in command else None

expected_image = os.environ["KUBERNETES_IMAGE"]
checks = {
    "the Kubernetes Redis image digest": redis.get("image") == expected_image and expected_image,
    "noeviction, like the Kubernetes Redis": flag("--maxmemory-policy") == "noeviction",
    "a memory ceiling": bool(flag("--maxmemory")),
    "no RDB snapshots": flag("--save") == "",
    "no append-only file": flag("--appendonly") == "no",
    "no published host port": not redis.get("ports"),
    "a restart across the daily reboot": redis.get("restart") == "unless-stopped",
    "a PING healthcheck for --wait": "redis-cli ping" in " ".join(redis.get("healthcheck", {}).get("test", [])),
    "a read-only root filesystem": redis.get("read_only") is True,
    "a non-root user": redis.get("user") == "999:1000",
    "no capabilities": redis.get("cap_drop") == ["ALL"],
    "the Supabase network the app slots join": list(redis.get("networks", {})) == ["supabase"]
        and document["networks"]["supabase"].get("name") == "supabase_default"
        and document["networks"]["supabase"].get("external") is True,
}
failed = [name for name, ok in checks.items() if not ok]
if failed:
    raise SystemExit("infra/redis/docker-compose.yml is missing: " + "; ".join(failed))
'

echo "redis compose tests passed"
