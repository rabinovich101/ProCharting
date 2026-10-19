#!/usr/bin/env bash
set -euo pipefail

# The caller has loaded app.env. This script never changes that file and never exposes the
# Docker socket to the web application. An unsuccessful candidate leaves the old collector up.
if [[ "${PROCHARTS_OBSERVABILITY_DEPLOY:-}" == off || "${PROCHARTS_OBSERVABILITY_DEPLOY:-}" == false ]]; then
  exit 0
fi

image_namespace="${PROCHARTS_IMAGE_NAMESPACE:-ghcr.io/rabinovich101}"
image="${PROCHARTS_OBSERVABILITY_IMAGE_REPO:-${image_namespace}/procharting-observability}:${PROCHARTS_IMAGE_TAG:?release tag is required}"
network="${PROCHARTS_SUPABASE_NETWORK:-supabase_default}"
candidate=procharts-observability-candidate
current=procharts-observability
previous=procharts-observability-previous
runtime_env="$(mktemp)"
chmod 600 "$runtime_env"
candidate_started=0
previous_renamed=0
promoted=0
previous_stopped=0
cleanup() {
  rm -f "$runtime_env"
  if [[ "$promoted" == 1 ]]; then docker rm -f "$current" >/dev/null 2>&1 || true; fi
  if [[ "$candidate_started" == 1 ]]; then docker rm -f "$candidate" >/dev/null 2>&1 || true; fi
  if [[ "$previous_renamed" == 1 ]]; then docker rename "$previous" "$current" >/dev/null 2>&1 || true; fi
  if [[ "$previous_stopped" == 1 ]]; then
    docker start "$current" >/dev/null 2>&1 || true
    docker exec "$current" node --input-type=module -e 'await fetch("http://127.0.0.1:8096/activate", {method:"POST",headers:{"x-procharts-observability-token":process.env.OBSERVABILITY_TOKEN},signal:AbortSignal.timeout(12000)});' >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

# Derive a domain-specific token so the admin password is never installed in the collector.
node --input-type=module - "$runtime_env" <<'NODE'
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
const password = process.env.PROCHARTS_ADMIN_PASSWORD?.trim();
const token = process.env.OBSERVABILITY_TOKEN?.trim() || (password ? createHash('sha256').update(`procharts-observability:${password}`).digest('hex') : '');
if (token.length < 32 || /[\r\n]/.test(token)) process.exit(1);
const values = {
  OBSERVABILITY_TOKEN: token,
  NODE_OPTIONS: '--max-old-space-size=160',
  OBSERVABILITY_PASSIVE: 'true',
  OBSERVABILITY_ARCHIVE_PATH: '/var/lib/procharts-observability',
  OBSERVABILITY_APP_ORIGIN: process.env.OBSERVABILITY_APP_ORIGIN || process.env.PROCHARTS_PUBLIC_ORIGIN || '',
  SCANNER_URL: process.env.SCANNER_URL || 'http://scanner:8090',
  MARKET_DATA_URL: process.env.MARKET_DATA_URL || 'http://market-data:8080',
  DATA_QUALITY_URL: process.env.DATA_QUALITY_URL || 'http://data-quality:8095',
  BACKTEST_WORKER_URL: process.env.BACKTEST_WORKER_URL || 'http://market-data:8080',
  OBSERVABILITY_HOST_PROC_PATH: '/host-proc',
  OBSERVABILITY_HOST_DISK_PATH: '/var/lib/procharts-observability',
  OBSERVABILITY_ALERT_WEBHOOK_URL: process.env.OBSERVABILITY_ALERT_WEBHOOK_URL || '',
  OBSERVABILITY_ALERT_WEBHOOK_TOKEN: process.env.OBSERVABILITY_ALERT_WEBHOOK_TOKEN || '',
  REDIS_URL: process.env.REDIS_URL || '',
  PROCHARTS_PUBLIC_ORIGIN: process.env.PROCHARTS_PUBLIC_ORIGIN || '',
};
if (Object.values(values).some((value) => /[\r\n]/.test(value))) process.exit(1);
writeFileSync(process.argv[2], Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n') + '\n', { mode: 0o600 });
NODE

docker pull "$image" >/dev/null
docker rm -f "$candidate" >/dev/null 2>&1 || true
mounts=(--mount type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock,readonly
  --mount type=volume,src=procharts-observability-archive,dst=/var/lib/procharts-observability
  --mount type=bind,src=/proc/meminfo,dst=/host-proc/meminfo,readonly
  --mount type=bind,src=/proc/loadavg,dst=/host-proc/loadavg,readonly
  --mount type=bind,src=/proc/stat,dst=/host-proc/stat,readonly)
groups=(--group-add 0)
if [[ -d /var/log/caddy ]]; then
  mounts+=(--mount type=bind,src=/var/log/caddy,dst=/host-caddy,readonly)
  groups+=(--group-add "$(stat -c '%g' /var/log/caddy)")
  if [[ -f /var/log/caddy/procharts.log ]]; then groups+=(--group-add "$(stat -c '%g' /var/log/caddy/procharts.log)"); fi
fi
if [[ -d /var/log/journal ]]; then mounts+=(--mount type=bind,src=/var/log/journal,dst=/host-journal/persistent,readonly); fi
if [[ -d /run/log/journal ]]; then mounts+=(--mount type=bind,src=/run/log/journal,dst=/host-journal/runtime,readonly); fi
options=(--restart unless-stopped --add-host host.docker.internal:host-gateway
  --read-only --cap-drop ALL --security-opt no-new-privileges:true --pids-limit 64
  --memory 512m --cpus 0.5 --log-driver json-file --log-opt max-size=10m --log-opt max-file=3
  "${mounts[@]}" "${groups[@]}")
# The rendered env's content, not its temporary path, so an unchanged configuration hashes the same.
config_hash="$({ printf '%s\n' "$network" "${options[@]}"; cat "$runtime_env"; } | node -e '
  const hash = require("node:crypto").createHash("sha256");
  process.stdin.on("data", (chunk) => hash.update(chunk));
  process.stdin.on("end", () => process.stdout.write(hash.digest("hex")));
')"

# deploy-vm.sh's image_release_signature: each commit's image has a new ID, but an unchanged
# service keeps its layers and config.
image_release_signature() {
  docker image inspect "$1" 2>/dev/null | node -e '
    const { createHash } = require("node:crypto");
    let input = "";
    process.stdin.on("data", (chunk) => { input += chunk; });
    process.stdin.on("end", () => {
      const image = JSON.parse(input)[0];
      const config = image.Config ?? {};
      const labels = { ...(config.Labels ?? {}) };
      delete labels["org.opencontainers.image.revision"];
      const signature = {
        architecture: image.Architecture,
        os: image.Os,
        rootfs: image.RootFS?.Layers ?? [],
        config: {
          env: config.Env ?? [],
          entrypoint: config.Entrypoint ?? [],
          cmd: config.Cmd ?? [],
          user: config.User ?? "",
          workingDir: config.WorkingDir ?? "",
          exposedPorts: config.ExposedPorts ?? {},
          healthcheck: config.Healthcheck ?? null,
          volumes: config.Volumes ?? {},
          stopSignal: config.StopSignal ?? "",
          shell: config.Shell ?? [],
          labels,
        },
      };
      process.stdout.write(createHash("sha256").update(JSON.stringify(signature)).digest("hex"));
    });
  '
}

# Every swap leaves /events answering 503 until activation, so a collector that already runs this
# image and configuration, is attached and accepts events stays in place.
collector_unchanged() {
  local state running_image running_signature target_signature
  case "${PROCHARTS_FORCE_DEPLOY:-0}" in 1|true|yes|on) return 1 ;; esac
  state="$(docker inspect --format "{{.State.Running}} {{.State.Health.Status}} {{index .Config.Labels \"procharts.observability.config\"}} {{if index .NetworkSettings.Networks \"$network\"}}attached{{end}}" "$current" 2>/dev/null)" || return 1
  [[ "$state" == "true healthy $config_hash attached" ]] || return 1
  running_image="$(docker inspect --format '{{.Image}}' "$current" 2>/dev/null)" || return 1
  running_signature="$(image_release_signature "$running_image")" || return 1
  target_signature="$(image_release_signature "$image")" || return 1
  [[ -n "$running_signature" && "$running_signature" == "$target_signature" ]] || return 1
  docker exec "$current" node --input-type=module -e '
    const response = await fetch("http://127.0.0.1:8096/health", { signal: AbortSignal.timeout(5000) });
    if (!response.ok || (await response.json()).active !== true) process.exit(1);
  ' >/dev/null 2>&1
}

if collector_unchanged; then
  echo 'Observability image and runtime configuration unchanged; reusing healthy collector.'
  exit 0
fi

docker run --detach --name "$candidate" --network none \
  --label "procharts.observability.config=$config_hash" \
  --env-file "$runtime_env" "${options[@]}" "$image" >/dev/null
candidate_started=1

ready=0
for ((attempt=1; attempt<=15; attempt+=1)); do
  if [[ "$(docker inspect --format '{{.State.Health.Status}}' "$candidate" 2>/dev/null)" == healthy ]]; then ready=1; break; fi
  sleep 2
done
if [[ "$ready" != 1 ]]; then
  echo 'Observability candidate did not pass its health check; previous collector retained.' >&2
  exit 1
fi

# Prove authentication and the retained Docker log transport, not only process liveness.
docker exec "$candidate" node --input-type=module -e '
  const response = await fetch("http://127.0.0.1:8096/snapshot?service=observability&schema=2", {
    headers: { "x-procharts-observability-token": process.env.OBSERVABILITY_TOKEN },
    signal: AbortSignal.timeout(12000),
  });
  const snapshot = await response.json();
  const source = snapshot.logs?.sources?.find((item) => item.service === "observability");
  if (!response.ok || source?.status !== "available" || source.detail?.startsWith("Partial")) process.exit(1);
' >/dev/null

# Attach only once its API is ready. The short overlap has two compatible read-only collectors.
docker network disconnect none "$candidate"
docker network connect --alias observability "$network" "$candidate"
if docker inspect "$current" >/dev/null 2>&1; then
  docker stop "$current" >/dev/null
  previous_stopped=1
  docker rename "$current" "$previous"
  previous_renamed=1
fi
docker rename "$candidate" "$current"
candidate_started=0
promoted=1
docker exec "$current" node --input-type=module -e '
  const response = await fetch("http://127.0.0.1:8096/activate", {
    method: "POST", headers: { "x-procharts-observability-token": process.env.OBSERVABILITY_TOKEN },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) process.exit(1);
' >/dev/null
promoted=0
previous_renamed=0
previous_stopped=0
docker rm -f "$previous" >/dev/null 2>&1 || true
echo 'Observability collector ready on the internal service network.'
