#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="$ROOT_DIR/services/market-data/docker-compose.yml"
MARKET_DATA_IMAGE="${MARKET_DATA_TEST_IMAGE:-procharting-market-data:ci}"
PYTHON_RUNNER_IMAGE="${PYTHON_RUNNER_TEST_IMAGE:-procharting-python-runner:ci}"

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
docker image inspect "$MARKET_DATA_IMAGE" >/dev/null
docker image inspect "$PYTHON_RUNNER_IMAGE" >/dev/null

compose_json="$(
  POSTGRES_PASSWORD=compose-contract-test \
  MARKET_DATA_IMAGE="$MARKET_DATA_IMAGE" \
  PYTHON_RUNNER_IMAGE="$PYTHON_RUNNER_IMAGE" \
    docker compose -f "$COMPOSE_FILE" config --format json
)"
socket_group="$(
  python3 -c '
import json, sys

document = json.load(sys.stdin)
groups = document["services"]["market-data"].get("group_add")
if groups != ["10001"]:
    raise SystemExit("market-data must receive only compiler socket GID 10001")
print(groups[0])
' <<<"$compose_json"
)"

test_token="$(python3 -c 'import secrets; print(secrets.token_hex(8))')"
test_id="procharting-python-socket-$test_token"
compose_project="procharting-socket-$test_token"
denied_container="${test_id}-denied"
allowed_container="${test_id}-allowed"
test_label="com.procharting.socket-test=$test_id"
created_supabase_network_id=""

compose() {
  POSTGRES_PASSWORD=compose-contract-test \
  MARKET_DATA_IMAGE="$MARKET_DATA_IMAGE" \
  PYTHON_RUNNER_IMAGE="$PYTHON_RUNNER_IMAGE" \
    docker compose \
      --project-name "$compose_project" \
      -f "$COMPOSE_FILE" \
      "$@"
}

remove_owned_container() {
  local container_name="$1"
  local owner

  owner="$(
    docker inspect \
      --format '{{ index .Config.Labels "com.procharting.socket-test" }}' \
      "$container_name" 2>/dev/null || true
  )"
  if [[ "$owner" == "$test_id" ]]; then
    docker rm --force "$container_name" >/dev/null 2>&1 || true
  fi
}

cleanup() {
  local current_network_id
  local network_owner

  remove_owned_container "$allowed_container"
  remove_owned_container "$denied_container"
  compose down --volumes --remove-orphans >/dev/null 2>&1 || true

  if [[ -n "$created_supabase_network_id" ]]; then
    current_network_id="$(
      docker network inspect --format '{{ .Id }}' supabase_default 2>/dev/null || true
    )"
    network_owner="$(
      docker network inspect \
        --format '{{ index .Labels "com.procharting.socket-test" }}' \
        supabase_default 2>/dev/null || true
    )"
    if [[ "$current_network_id" == "$created_supabase_network_id" && \
      "$network_owner" == "$test_id" ]]; then
      docker network rm supabase_default >/dev/null 2>&1 || true
    fi
  fi
}
trap cleanup EXIT

# The market-data service joins this pre-existing production network. Create a
# labeled placeholder only when the test daemon does not already have one.
if ! docker network inspect supabase_default >/dev/null 2>&1; then
  created_supabase_network_id="$(docker network create --label "$test_label" supabase_default)"
fi

compose up --detach --no-deps python-runner >/dev/null
runner_container="$(compose ps --quiet python-runner)"
[[ -n "$runner_container" ]] || {
  echo "Compose did not create the Python compiler container." >&2
  exit 1
}

socket_volume="$(
  docker inspect \
    --format '{{ range .Mounts }}{{ if eq .Destination "/run/python-runner" }}{{ .Name }}{{ end }}{{ end }}' \
    "$runner_container"
)"
[[ -n "$socket_volume" ]] || {
  echo "Compose did not mount the Python compiler socket volume." >&2
  exit 1
}

runner_ready=0
for _ in {1..40}; do
  if compose exec --no-TTY python-runner python -c '
import json
import socket
from http.client import HTTPConnection

connection = HTTPConnection("localhost", timeout=1)
connection.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
connection.sock.settimeout(1)
connection.sock.connect("/run/python-runner/compiler.sock")
connection.request("GET", "/health", headers={"Connection": "close"})
response = connection.getresponse()
payload = json.load(response)
connection.close()
raise SystemExit(0 if response.status == 200 and payload.get("status") == "ok" else 1)
' >/dev/null 2>&1; then
    runner_ready=1
    break
  fi
  sleep 0.25
done
[[ "$runner_ready" == "1" ]] || {
  echo "Python compiler did not become ready." >&2
  exit 1
}

[[ "$(docker exec "$runner_container" stat -c '%u:%g:%a' /run/python-runner)" == \
  "10001:10001:770" ]]
[[ "$(docker exec "$runner_container" stat -c '%u:%g:%a' /run/python-runner/compiler.sock)" == \
  "10001:10001:660" ]]

denied_probe='import { createConnection } from "node:net";
await new Promise((resolve, reject) => {
  const socket = createConnection({ path: "/run/python-runner/compiler.sock" });
  const timeout = setTimeout(() => {
    socket.destroy();
    reject(new Error("permission probe timed out"));
  }, 2000);
  socket.once("connect", () => {
    clearTimeout(timeout);
    socket.destroy();
    reject(new Error("UID/GID 1000 unexpectedly opened the private compiler socket"));
  });
  socket.once("error", (error) => {
    clearTimeout(timeout);
    if (error?.code !== "EACCES") {
      reject(error);
      return;
    }
    resolve();
  });
});'

client_probe='const { PythonRunnerClient } = await import("./dist/services/market-data/src/python-runner.js");
if (process.getuid() !== 1000 || process.getgid() !== 1000) {
  throw new Error("market-data must retain runtime UID/GID 1000");
}
if (!process.getgroups().includes(10001)) {
  throw new Error("Compose did not grant compiler socket GID 10001");
}
const client = new PythonRunnerClient({ socketPath: "/run/python-runner/compiler.sock" }, { timeoutMs: 2000 });
const healthy = await client.health();
if (!healthy) throw new Error("Compose market-data could not reach the compiler health endpoint");'

# UID/GID 1000 alone must receive EACCES from the private compiler socket.
docker run --rm \
  --name "$denied_container" \
  --label "$test_label" \
  --read-only \
  --network none \
  --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --user 1000:1000 \
  --volume "$socket_volume:/run/python-runner:ro" \
  --entrypoint node \
  "$MARKET_DATA_IMAGE" \
  --input-type=module -e "$denied_probe"

# Exercise the real Compose service so group_add, the image user, and the
# read-only named-volume mount must all agree with the rendered contract.
compose run --detach --no-deps \
  --name "$allowed_container" \
  --label "$test_label" \
  --entrypoint node \
  market-data \
  --input-type=module -e "$client_probe"

[[ "$(docker inspect --format '{{ json .HostConfig.GroupAdd }}' "$allowed_container")" == \
  "[\"$socket_group\"]" ]]
[[ "$(
  docker inspect \
    --format '{{ range .Mounts }}{{ if eq .Destination "/run/python-runner" }}{{ .Name }}:{{ .RW }}{{ end }}{{ end }}' \
    "$allowed_container"
)" == "$socket_volume:false" ]]

allowed_exit="$(docker wait "$allowed_container")"
if [[ "$allowed_exit" != "0" ]]; then
  docker logs "$allowed_container" >&2
  exit 1
fi

echo "Market-data Compose Python socket contract passed."
